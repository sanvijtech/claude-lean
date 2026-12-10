import { describe as group, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { VERIFY, introduced, isTestFile } from '../hooks/guard'

const asTyped = { origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 80 } }
const leanCmd = (args: string) => ({ command: 'lean', args, ...asTyped })

const ids = (path: string, before: string, after: string) => introduced(path, before, after).map(f => f.rule)

group('guard', () => {
  test('flags a new empty catch, not one that was already there', () => {
    expect(ids('src/a.ts', '', 'try { go() } catch (e) {}')).toEqual(['empty-catch'])
    expect(ids('src/a.ts', 'try { go() } catch (e) {}', 'try { go(1) } catch (e) {}')).toEqual([])
  })

  test('lean-ok on the line lets an intended exception through', () => {
    expect(ids('src/a.ts', '', 'try { rm() } catch {} // lean-ok: best-effort cleanup')).toEqual([])
  })

  test('python: except/pass and bare except', () => {
    expect(ids('app/x.py', '', 'try:\n    go()\nexcept ValueError:\n    pass\n')).toEqual(['except-pass'])
    expect(ids('app/x.py', '', 'try:\n    go()\nexcept:\n    raise\n')).toEqual(['bare-except'])
  })

  test('log-and-continue and swallowed promises', () => {
    expect(ids('src/a.ts', '', 'try { go() } catch (e) { console.log(e) }')).toEqual(['catch-only-logs'])
    expect(ids('src/a.ts', '', 'load().catch(() => {})')).toEqual(['swallowed-promise'])
  })

  test('type suppressions in code, but not in tests', () => {
    expect(ids('src/a.ts', '', 'const x = y as any')).toEqual(['type-suppression'])
    expect(ids('src/a.test.ts', '', 'const x = y as any')).toEqual([])
  })

  test('weakened tests: skip, only, removed assertions', () => {
    expect(ids('src/a.test.ts', '', 'it.skip("works", () => {})')).toEqual(['skipped-test'])
    expect(ids('src/a.ts', '', 'it.skip("works", () => {})')).toEqual([])
    expect(ids('src/a.test.ts', 'expect(a).toBe(1)\nexpect(b).toBe(2)', 'expect(a).toBe(1)')).toEqual(['removed-assertions'])
  })

  test('security: TLS off, SQL built from strings, but tagged sql templates pass', () => {
    expect(ids('src/a.ts', '', 'https.request({ rejectUnauthorized: false })')).toEqual(['tls-off'])
    expect(ids('src/a.ts', '', 'db.query("SELECT * FROM u WHERE id=" + id)')).toEqual(['sql-concat'])
    expect(ids('src/a.ts', '', 'db.query(sql`SELECT * FROM u WHERE id=${id}`)')).toEqual([])
    expect(ids('app/q.py', '', 'cur.execute(f"SELECT * FROM u WHERE id={uid}")')).toEqual(['sql-concat'])
  })

  test('money as float, and TODOs not tracked as lean-debt', () => {
    expect(ids('src/a.ts', '', 'const totalPrice = parseFloat(input)')).toEqual(['float-money'])
    expect(ids('src/a.ts', '', '// TODO: paginate')).toEqual(['untracked-todo'])
    expect(ids('src/a.ts', '', '// lean-debt: no pagination; upgrade when > 500 rows')).toEqual([])
  })

  test('docs are not scanned; test files are recognised', () => {
    expect(ids('README.md', '', 'catch (e) {}')).toEqual([])
    expect(isTestFile('src/__tests__/a.ts')).toBe(true)
    expect(isTestFile('app/test_api.py')).toBe(true)
    expect(isTestFile('src/latest.ts')).toBe(false)
  })

  test('verification commands', () => {
    for (const c of ['npx jest src', 'npm test', 'npm run typecheck', 'pytest -q', 'cd app && ./gradlew testDebug', 'go test ./...', 'npx tsc --noEmit'])
      expect(VERIFY.test(c)).toBe(true)
    for (const c of ['ls -la', 'git status', 'cat src/latest.ts'])
      expect(VERIFY.test(c)).toBe(false)
  })
})

/** The engine beneath the plugin: files in memory, tools that succeed. */
function world(on: On, files: Map<string, string>) {
  mock.store(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('fs.read', (_, e) => {
    const t = files.get(e.path)
    if (t === undefined) throw new Error('ENOENT')
    return { value: t }
  })
  on('tool.call', (_, e) => {
    const input = e as unknown as Record<string, string>
    if (e.tool === 'Write') files.set(input.file_path!, input.content!)
    if (e.tool === 'Edit') files.set(input.file_path!, (files.get(input.file_path!) ?? '').replace(input.old_string!, input.new_string!))
    return { result: {}, text: 'ok' }
  })
  on('classic.Stop', () => ({}))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' as const }] }))
  const spawned: string[] = []
  on('agent.spawn', (_, e) => {
    spawned.push(e.prompt)
    return { model: 'm', agentId: 'a1' }
  })
  return { spawned }
}

test('an edit that swallows an error is flagged, and the turn cannot end until it is fixed and verified', async ($, on) => {
  const files = new Map([['/w/src/pay.ts', 'export function pay() {\n  charge()\n}\n']])
  world(on, files)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'make pay safe', turnId: 't1' })

  const r = await $.tool.call({ tool: 'Edit', file_path: '/w/src/pay.ts', old_string: '  charge()', new_string: '  try { charge() } catch (e) {}' })
  expect(String(r.context?.join('\n'))).toContain('empty-catch')

  const first = await $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'Done.' })
  expect(String(first.block)).toContain('Unresolved lean guard flags')
  expect(String(first.block)).toContain('no tests, type-check or build ran')

  await $.tool.call({ tool: 'Edit', file_path: '/w/src/pay.ts', old_string: '  try { charge() } catch (e) {}', new_string: '  try { charge() } catch (e) { throw new PaymentError("charge failed", { cause: e }) }' })
  await $.tool.call({ tool: 'Bash', command: 'npx jest src/pay' })
  const second = await $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'Fixed and tested.' })
  expect(second.block).toBe(undefined)
})

test('the gate stands aside on its own re-prompt, for questions, and at lite', async ($, on) => {
  const files = new Map<string, string>()
  world(on, files)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'add a helper', turnId: 't2' })
  await $.tool.call({ tool: 'Write', file_path: '/w/src/util.ts', content: 'export const twice = (n: number) => n * 2\n' })

  expect((await $.classic.Stop({ stop_hook_active: true, last_assistant_message: 'Done.' })).block).toBe(undefined)
  expect((await $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'Should I add tests?' })).block).toBe(undefined)
  await $.command.run(leanCmd('lite'))
  expect((await $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'Done.' })).block).toBe(undefined)
})

test('strict asks for a test change alongside code changes', async ($, on) => {
  const files = new Map<string, string>()
  world(on, files)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run(leanCmd('strict'))
  await $.turn.start({ text: 'add parsing', turnId: 't3' })
  await $.tool.call({ tool: 'Write', file_path: '/w/src/parse.ts', content: 'export const parse = (s: string) => s.split(",")\n' })
  await $.tool.call({ tool: 'Bash', command: 'npx tsc --noEmit' })
  const r = await $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'Done.' })
  expect(String(r.block)).toContain('without a test change')
})

test('rules reach the system prompt and coding subagents, not read-only ones', async ($, on) => {
  const { spawned } = world(on, new Map())
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  const composed = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] })
  const lean = composed.sections.find(s => s.id === 'lean:rules')
  expect(lean?.text).toContain('Never cut')
  expect(lean?.scope).toBe('session')

  const base = { tool_use_id: 'tu', description: 'd', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm', background: false, fork: false } as const
  await $.agent.spawn({ ...base, prompt: 'fix the bug', subagentType: 'general-purpose' })
  await $.agent.spawn({ ...base, prompt: 'find the file', subagentType: 'Explore' })
  expect(spawned.some(p => p.startsWith('fix the bug') && p.includes('<lean-rules'))).toBe(true)
  expect(spawned.some(p => p === 'find the file')).toBe(true)

  await $.command.run(leanCmd('off'))
  const off = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] })
  expect(off.sections.some(s => s.id === 'lean:rules')).toBe(false)
})
