import type { EngineInterface, Register } from 'claude-code'

import { VERIFY, describe, introduced, isCodeFile, isTestFile } from './guard'
import { LEVELS, LEVEL_NOTE, READ_ONLY_AGENTS, type Level, subagentRules, systemRules } from './rules'

type Engine = EngineInterface

type Flag = { path: string; rule: string; snippet: string }
type TurnState = {
  codeEdited: Set<string>
  testEdited: boolean
  lastEdit: number
  lastVerify: number
  flags: Flag[]
}
type Stats = { flags: number; blocks: number }

// Module variables start over on a reload: a lost turn only skips one gate.
let turn: TurnState | undefined
let clock = 0
let notePending: Level | undefined

const fresh = (): TurnState => ({ codeEdited: new Set(), testEdited: false, lastEdit: 0, lastVerify: 0, flags: [] })

async function level($: Engine): Promise<Level> {
  const v = await $.store.get('level')
  return LEVELS.includes(v as Level) ? (v as Level) : 'full'
}

async function bump($: Engine, key: keyof Stats, n = 1): Promise<void> {
  const s = ((await $.store.get('stats')) as Stats | undefined) ?? { flags: 0, blocks: 0 }
  s[key] += n
  await $.store.set('stats', s)
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()

/** The file's text before and after an edit tool call, as far as the input tells. */
async function beforeAfter($: Engine, input: Record<string, unknown>): Promise<{ path: string; before: string; after: string } | undefined> {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '')
  switch (String(input.tool)) {
    case 'Edit':
      return { path: str('file_path'), before: str('old_string'), after: str('new_string') }
    case 'MultiEdit': {
      const edits = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : []
      return {
        path: str('file_path'),
        before: edits.map(x => String(x.old_string ?? '')).join('\n'),
        after: edits.map(x => String(x.new_string ?? '')).join('\n'),
      }
    }
    case 'Write': {
      let before = ''
      try {
        before = await $.fs.read(str('file_path'))
      } catch {
        // A new file: nothing before.
      }
      return { path: str('file_path'), before, after: str('content') }
    }
    case 'NotebookEdit':
      return { path: str('notebook_path'), before: '', after: str('new_source') }
    default:
      return undefined
  }
}

async function unresolved($: Engine, flags: readonly Flag[]): Promise<Flag[]> {
  const open: Flag[] = []
  const texts = new Map<string, string>()
  for (const f of flags) {
    if (!f.snippet) {
      open.push(f) // removed assertions: cannot be re-checked by text; ask once
      continue
    }
    if (!texts.has(f.path)) {
      try {
        texts.set(f.path, norm(await $.fs.read(f.path)))
      } catch {
        texts.set(f.path, '')
      }
    }
    if (texts.get(f.path)!.includes(f.snippet)) open.push(f)
  }
  return open
}

async function checkWorkingTree($: Engine): Promise<string> {
  const cwd = await $.session.cwd()
  const diff = await $.process.run(['git', 'diff', '--no-color', '--no-ext-diff', '-U0', 'HEAD'], { cwd, timeoutMs: 30000 })
  if (diff.exitCode !== 0) return 'lean check needs a git repository with at least one commit.'
  const files = new Map<string, { removed: string[]; added: string[] }>()
  let cur: { removed: string[]; added: string[] } | undefined
  for (const line of diff.stdout.split('\n')) {
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).replace(/^b\//, '')
      cur = p === '/dev/null' ? undefined : { removed: [], added: [] }
      if (cur) files.set(p, cur)
    } else if (line.startsWith('--- ')) {
      continue
    } else if (cur && line.startsWith('+')) cur.added.push(line.slice(1))
    else if (cur && line.startsWith('-')) cur.removed.push(line.slice(1))
  }
  const untracked = await $.process.run(['git', 'ls-files', '--others', '--exclude-standard'], { cwd, timeoutMs: 30000 })
  for (const p of untracked.stdout.split('\n').filter(Boolean).slice(0, 60)) {
    if (!isCodeFile(p)) continue
    try {
      files.set(p, { removed: [], added: [await $.fs.read(`${cwd}/${p}`)] })
    } catch {
      // Unreadable or too large: skipped.
    }
  }
  const reports: string[] = []
  for (const [p, f] of files) {
    const found = introduced(p, f.removed.join('\n'), f.added.join('\n'))
    if (found.length) reports.push(describe(p, found).split('\n').slice(0, -1).join('\n'))
  }
  const truncated = diff.isStdoutTruncated ? '\n(The diff was too large to read whole; some files were not checked.)' : ''
  return (reports.length ? reports.join('\n\n') : `No new problems in ${files.size} changed file${files.size === 1 ? '' : 's'}.`) + truncated
}

async function listDebt($: Engine): Promise<string> {
  const cwd = await $.session.cwd()
  const r = await $.process.run(['git', 'grep', '-n', '-I', '-e', 'lean-debt:'], { cwd, timeoutMs: 30000 })
  if (r.exitCode === 1) return 'No lean-debt markers in this repository.'
  if (r.exitCode !== 0) return 'lean debt needs a git repository.'
  const lines = r.stdout.split('\n').filter(Boolean)
  return [`${lines.length} lean-debt marker${lines.length === 1 ? '' : 's'}:`, ...lines.slice(0, 100)].join('\n')
}

const HELP = [
  '/lean                     level and counts',
  '/lean lite|full|strict|off   change the level (default full)',
  '/lean check               scan uncommitted changes for the guard’s problems',
  '/lean debt                list lean-debt markers in the repository',
].join('\n')

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'lean', description: 'Lean code: level, check uncommitted changes, list lean-debt' })
    return next(e)
  })

  // The rules ride the system prompt, after the cache boundary.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const text = systemRules(await level($))
    if (!text) return composed
    return {
      sections: [...composed.sections.filter(s => s.id !== 'lean:rules'), { id: 'lean:rules', text, scope: 'session' as const }],
    }
  })

  // A level change mid-conversation reaches the model with the next prompt.
  on('prompt.submit', ($, e, next) => {
    if (notePending === undefined || e.command) return next(e)
    const note = LEVEL_NOTE[notePending]
    notePending = undefined
    return next({ ...e, context: [...(e.context ?? []), note] })
  }).catch(($, e, next) => next(e))

  on('agent.spawn', async ($, e, next) => {
    if (READ_ONLY_AGENTS.has(e.subagentType)) return next(e)
    const rules = subagentRules(await level($))
    return next(rules ? { ...e, prompt: `${e.prompt}\n\n${rules}` } : e)
  }).catch(($, e, next) => next(e))

  on('turn.start', ($, e, next) => {
    // A continuation (empty text, e.g. after the done-gate) keeps the turn's record.
    if (e.agentId === undefined && (e.text !== '' || !turn)) turn = fresh()
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    const tool = String(e.tool)
    const edit = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(tool) ? await beforeAfter($, input) : undefined
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError === true) return ran
    const lv = await level($)
    if (lv === 'off') return ran
    turn ??= fresh()
    if (tool === 'Bash' && typeof input.command === 'string' && VERIFY.test(input.command)) {
      turn.lastVerify = ++clock
      return ran
    }
    if (!edit || !edit.path) return ran
    if (isTestFile(edit.path)) turn.testEdited = true
    else if (isCodeFile(edit.path)) {
      turn.codeEdited.add(edit.path)
      turn.lastEdit = ++clock
    }
    const found = introduced(edit.path, edit.before, edit.after)
    if (found.length === 0) return ran
    for (const f of found) turn.flags.push({ path: edit.path, rule: f.rule, snippet: f.snippet })
    await bump($, 'flags', found.length)
    return { ...ran, context: [...(ran.context ?? []), describe(edit.path, found)] }
  }).catch(($, e, next) => next(e))

  // The done-gate: one re-prompt when the turn ends unverified or with open flags.
  on('classic.Stop', async ($, e, next) => {
    const result = await next(e)
    const state = turn
    if (e.stop_hook_active || result.block || !state) return result
    const lv = await level($)
    if (lv === 'off' || lv === 'lite') return result
    if ((e.last_assistant_message ?? '').trim().endsWith('?')) return result // asking the person
    const problems: string[] = []
    const open = await unresolved($, state.flags)
    if (open.length) {
      problems.push(
        `Unresolved lean guard flags:\n${open
          .slice(0, 8)
          .map(f => `- ${f.path}: ${f.rule}${f.snippet ? ` — \`${f.snippet}\`` : ''}`)
          .join('\n')}\nFix them or add \`lean-ok: <reason>\` on the line.`,
      )
    }
    if (state.codeEdited.size && state.lastVerify < state.lastEdit) {
      problems.push(
        `Code changed (${[...state.codeEdited].slice(0, 5).join(', ')}) but no tests, type-check or build ran since the last edit. Run the relevant ones, or say in one line why none can run.`,
      )
    }
    if (lv === 'strict' && state.codeEdited.size && !state.testEdited) {
      problems.push('Strict level: code changed without a test change. Add or update a test covering a boundary and a failure case, or say in one line why none applies.')
    }
    if (!problems.length) return result
    state.flags = []
    await bump($, 'blocks')
    return { ...result, block: `lean done-gate:\n${problems.join('\n\n')}` }
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'lean' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (LEVELS.includes(arg as Level)) {
      await $.store.set('level', arg)
      notePending = arg as Level
      return { text: `lean: level ${arg}. It applies from your next message; new sessions start with it.` }
    }
    switch (arg) {
      case '':
      case 'status': {
        const s = ((await $.store.get('stats')) as Stats | undefined) ?? { flags: 0, blocks: 0 }
        return { text: `lean: level ${await level($)} · guard flags so far: ${s.flags} · done-gate stops: ${s.blocks}\n\n${HELP}` }
      }
      case 'check':
        return { text: await checkWorkingTree($) }
      case 'debt':
        return { text: await listDebt($) }
      default:
        return { text: HELP }
    }
  })
}
