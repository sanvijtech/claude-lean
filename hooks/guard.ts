// Pure detectors for the lean edit guard: no `$`, so tests call them directly.
// A finding is only reported when an edit adds it (more matches after than before),
// and never on a line that carries `lean-ok: <reason>`.

export type Lang = 'js' | 'py' | 'jvm' | 'swift' | 'go' | 'rust' | 'cs' | 'dart' | 'php' | 'ruby' | 'c' | 'other'

export type Rule = {
  id: string
  why: string
  re: RegExp
  langs?: readonly Lang[]
  testsOnly?: boolean
  multiline?: boolean
}

export type Finding = { rule: string; why: string; snippet: string }

const EXT: Record<string, Lang> = {
  js: 'js', jsx: 'js', ts: 'js', tsx: 'js', mjs: 'js', cjs: 'js', mts: 'js', cts: 'js', vue: 'js', svelte: 'js',
  py: 'py', pyi: 'py',
  java: 'jvm', kt: 'jvm', kts: 'jvm', scala: 'jvm', groovy: 'jvm',
  swift: 'swift', go: 'go', rs: 'rust', cs: 'cs', dart: 'dart', php: 'php', rb: 'ruby',
  c: 'c', h: 'c', cc: 'c', cpp: 'c', hpp: 'c', m: 'c', mm: 'c',
}

const CODE_EXT = new Set([...Object.keys(EXT), 'sql', 'sh', 'bash', 'zsh', 'lua', 'ex', 'exs', 'erl', 'hs', 'clj', 'r', 'jl'])

function ext(path: string): string {
  const name = path.split('/').pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

export function langOf(path: string): Lang {
  return EXT[ext(path)] ?? 'other'
}

export function isCodeFile(path: string): boolean {
  return CODE_EXT.has(ext(path))
}

export function isTestFile(path: string): boolean {
  return /(^|\/)(__tests__|__mocks__|tests?|spec|specs|e2e|androidTest|testing)\/|[._-](test|spec|e2e)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py|dart|exs?)$|Tests?\.(swift|kt|java|cs|m)$/i.test(path)
}

const CURLY: readonly Lang[] = ['js', 'jvm', 'swift', 'cs', 'dart', 'php', 'c']

export const RULES: readonly Rule[] = [
  // Errors that disappear
  { id: 'empty-catch', why: 'swallows the error', re: /catch\s*(\([^)]*\))?\s*\{\s*\}/g, langs: CURLY, multiline: true },
  { id: 'catch-only-logs', why: 'logs and carries on as if nothing failed', re: /catch\s*(\([^)]*\))?\s*\{\s*(console\.(log|warn|error|debug)\([^;{}]*\)|\w+\.printStackTrace\(\)|print(ln)?\([^;{}]*\)|NSLog\([^;{}]*\));?\s*\}/g, langs: CURLY, multiline: true },
  { id: 'swallowed-promise', why: 'discards the rejection', re: /\.catch\(\s*(\(\s*[\w\s,]*\)|\w+)?\s*=>\s*(\{\s*\}|null|undefined|void 0)\s*\)/g, langs: ['js'] },
  { id: 'except-pass', why: 'swallows the exception', re: /except\b[^:\n]*:\s*\n\s*(pass|\.\.\.|continue)\s*(#.*)?$/gm, langs: ['py'], multiline: true },
  { id: 'bare-except', why: 'catches everything, including KeyboardInterrupt and SystemExit', re: /^\s*except\s*:/gm, langs: ['py'] },
  { id: 'try-discard', why: 'discards the error (try? / try!)', re: /^\s*(_\s*=\s*)?try[?!]\s/gm, langs: ['swift'] },
  { id: 'ignored-error', why: 'discards a returned error', re: /^\s*_\s*(,\s*_\s*)?=\s*[\w.]+\(/gm, langs: ['go'] },
  { id: 'unwrap', why: 'panics instead of handling the error', re: /\.(unwrap|expect)\(/g, langs: ['rust'] },
  // Types and tooling turned off
  { id: 'type-suppression', why: 'silences the type checker', re: /@ts-(ignore|nocheck|expect-error)|\bas\s+any\b|:\s*any\b|<any>/g, langs: ['js'] },
  { id: 'type-suppression', why: 'silences the type checker or linter', re: /#\s*type:\s*ignore|#\s*noqa|#\s*pylint:\s*disable|#\s*pyright:\s*ignore/g, langs: ['py'] },
  { id: 'lint-disable', why: 'turns a check off', re: /eslint-disable|biome-ignore|@SuppressWarnings\(|@Suppress\(|swiftlint:disable|\/\/\s*nolint|#!?\[allow\(|rubocop:disable|phpcs:ignore/g },
  // Tests made weaker
  { id: 'skipped-test', why: 'skips or isolates a test', re: /\b(it|test|describe|context)\.(skip|only|todo)\(|\bx(it|test|describe)\(|\bf(it|describe)\(|@pytest\.mark\.(skip|xfail)|@(Ignore|Disabled)\b|\bt\.Skip(Now|f)?\(|XCTSkip|#\[ignore\]|\bpending\(/g, testsOnly: true },
  // Security
  { id: 'tls-off', why: 'disables certificate or TLS checks', re: /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|verify\s*=\s*False|InsecureSkipVerify\s*:\s*true|SSL_VERIFYPEER\s*,\s*(0|false)|NSAllowsArbitraryLoads|trustAllCerts|ALLOW_ALL_HOSTNAME_VERIFIER|ServerCertificateValidationCallback\s*=.*=>\s*true/gi },
  { id: 'code-injection', why: 'runs code or shell built from strings', re: /\beval\s*\(|new\s+Function\s*\(|shell\s*=\s*True|\bexec(Sync)?\s*\(\s*`[^`]*\$\{|os\.system\s*\(\s*f?["'][^"']*(\{|%s)/g },
  { id: 'sql-concat', why: 'builds SQL from strings (use parameters)', re: /\b(SELECT|INSERT|UPDATE|DELETE)\b[^;\n]*["']\s*\+\s*\w|(?<!sql)`[^`]*\b(SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{|f["'][^"'\n]*\b(SELECT|INSERT|UPDATE|DELETE)\b[^"'\n]*\{|["'][^"'\n]*\b(SELECT|INSERT|UPDATE|DELETE)\b[^"'\n]*%s["']\s*%/gi },
  { id: 'xss-sink', why: 'renders unescaped HTML', re: /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|document\.write\(|v-html=|\|\s*safe\b|bypassSecurityTrust\w*\(|html_safe\b/g },
  { id: 'hardcoded-secret', why: 'puts a secret in source', re: /\b(api[_-]?key|secret|passw(or)?d|private[_-]?key|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*["'][^"'\s]{8,}["']/gi },
  { id: 'weak-hash', why: 'uses a broken hash for secrets', re: /\b(md5|sha1)\b[^\n]*\b(pass|pwd|secret|token)/gi },
  // Correctness smells
  { id: 'float-money', why: 'binary floats lose cents: use integer minor units or a decimal type', re: /\b\w*(price|amount|total|balance|cost|salary|fee|money|currency)\w*\s*[:=]\s*(parseFloat|Number|float|Double)\s*\(/gi },
  { id: 'debug-leftover', why: 'debug statement left in', re: /^\s*debugger;?\s*$|\bbreakpoint\(\)|pdb\.set_trace\(|import\s+i?pdb\b|binding\.pry|\bdbg!\(/gm },
  { id: 'untracked-todo', why: 'note a shortcut as `lean-debt: <limit>; upgrade when <trigger>` so it is tracked', re: /\b(TODO|FIXME|HACK|XXX)\b(?![^\n]*lean-debt:)/g },
]

const ASSERT = /\b(expect|assert\w*|XCTAssert\w*|assertThat|should\.\w+|t\.(Error|Errorf|Fatal|Fatalf)|require\.\w+|verify)\s*[(.]/g

function applies(rule: Rule, lang: Lang, isTest: boolean): boolean {
  if (rule.testsOnly && !isTest) return false
  if (rule.langs && !rule.langs.includes(lang)) return false
  // Tests may legitimately unwrap, use any, or skip TODO tracking.
  if (isTest && ['unwrap', 'type-suppression', 'untracked-todo', 'hardcoded-secret'].includes(rule.id)) return false
  return true
}

/** Each match of a rule in `text`, as the trimmed line(s) it sits on; lean-ok lines excluded. */
function matches(rule: Rule, text: string): string[] {
  const out: string[] = []
  rule.re.lastIndex = 0
  for (const m of text.matchAll(rule.re)) {
    const start = text.lastIndexOf('\n', m.index ?? 0) + 1
    const endIdx = text.indexOf('\n', (m.index ?? 0) + m[0].length)
    const span = text.slice(start, endIdx < 0 ? undefined : endIdx)
    // lean-ok on the matched line or the line after it (block comments under a catch).
    const nextLineEnd = endIdx < 0 ? -1 : text.indexOf('\n', endIdx + 1)
    const after = endIdx < 0 ? '' : text.slice(endIdx + 1, nextLineEnd < 0 ? undefined : nextLineEnd)
    if (/lean-ok:/.test(span) || /lean-ok:/.test(after)) continue
    out.push(span.replace(/\s+/g, ' ').trim().slice(0, 160))
  }
  return out
}

export function scan(path: string, text: string): Finding[] {
  const lang = langOf(path)
  const isTest = isTestFile(path)
  const found: Finding[] = []
  for (const rule of RULES) {
    if (!applies(rule, lang, isTest)) continue
    for (const snippet of matches(rule, text)) found.push({ rule: rule.id, why: rule.why, snippet })
  }
  return found
}

/** Findings the edit adds: per rule, matches in `after` beyond those already in `before`. */
export function introduced(path: string, before: string, after: string): Finding[] {
  if (!isCodeFile(path) && !/\.(plist|ya?ml|json|env|html|xml|gradle)$/i.test(path)) return []
  const was = scan(path, before)
  const now = scan(path, after)
  const out: Finding[] = []
  const byRule = new Map<string, Finding[]>()
  for (const f of now) byRule.set(f.rule, [...(byRule.get(f.rule) ?? []), f])
  for (const [rule, list] of byRule) {
    const old = was.filter(f => f.rule === rule)
    const extra = list.length - old.length
    if (extra <= 0) continue
    const oldSnips = new Set(old.map(f => f.snippet))
    const fresh = list.filter(f => !oldSnips.has(f.snippet))
    out.push(...(fresh.length ? fresh : list).slice(0, Math.max(extra, 1)))
  }
  if (isTestFile(path)) {
    const a = (before.match(ASSERT) ?? []).length
    const b = (after.match(ASSERT) ?? []).length
    if (before && b < a) {
      out.push({ rule: 'removed-assertions', why: `removes ${a - b} assertion${a - b > 1 ? 's' : ''} from a test`, snippet: '' })
    }
  }
  return out
}

export function describe(path: string, findings: readonly Finding[]): string {
  const lines = findings.slice(0, 8).map(f => `- ${f.rule}: ${f.why}${f.snippet ? ` — \`${f.snippet}\`` : ''}`)
  const more = findings.length > 8 ? [`- … and ${findings.length - 8} more`] : []
  return [
    `lean guard: this change to ${path} adds:`,
    ...lines,
    ...more,
    'Fix each one, or if it is truly intended, put `lean-ok: <reason>` on that line. Unresolved flags block finishing the turn.',
  ].join('\n')
}

/** Commands that count as verifying a change: tests, type-checks, linters, builds. */
export const VERIFY =
  /\b(jest|vitest|mocha|ava|karma|pytest|unittest|tox|nox|tsc|mypy|pyright|ruff|flake8|pylint|eslint|biome|swiftlint|ktlint|detekt|phpunit|rspec|minitest|playwright|cypress|maestro|xcodebuild|ctest)\b|\b(go|cargo|swift|dotnet|deno|bun|flutter|dart)\s+(test|vet|check|clippy|build|analyze)\b|\b(npm|yarn|pnpm)\s+(run\s+)?(test|lint|typecheck|type-check|check|build|verify)\b|\bgradlew?\s+[^\n]*\b(test|check|lint|build|assemble)\w*|\bmvn\s+[^\n]*\b(test|verify|package)\b|\bmake\s+(test|check|lint)\b|\bnode\s+--test\b|\bplugin\s+(test|validate)\b|\bpython3?\s+-m\s+(pytest|unittest|mypy)\b/i
