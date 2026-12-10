export type Level = 'lite' | 'full' | 'strict' | 'off'
export const LEVELS: readonly Level[] = ['lite', 'full', 'strict', 'off']

const LADDER_FULL = `Write the least code that fully solves the task. Take the first option that works:
1. Not needed? Don't build unrequested features, options or config; mention them in one line instead.
2. Already in this codebase? Search, then reuse it.
3. Standard library or platform feature? Use it.
4. A dependency already installed? Use it. Never add a dependency for a few lines.
5. Otherwise the smallest clear code: no speculative abstractions, wrappers or layers.
Fix bugs once, at the root cause, after finding every caller. Keep the diff on task: no drive-by refactors or reformatting. Delete dead code you create.`

const LADDER_LITE = `Prefer the smallest clear solution: reuse what the codebase and standard library already have, add no dependency for a few lines, and build no speculative abstractions or unrequested features.`

const NEVER_CUT = `Never cut, whatever the size of the change (these outrank brevity):
- Errors: handle every failure path of I/O, network, database, file, parsing, processes and async work. No empty catch, no swallowed or log-and-continue errors, no unawaited promises. Keep the original cause and add context. Release resources on every path. Network calls get timeouts; retry only idempotent operations.
- Validation: check inputs where they enter (user input, API and CLI arguments, env and config, deserialized data, public function contracts): type, range, format, size. Fail early with a clear message.
- Boundary values: for each branch, loop and calculation, decide the behaviour for empty, null/undefined, 0, 1, negative, min/max and overflow, off-by-one (inclusive vs exclusive), duplicates, very large input, unicode and whitespace, time zones/DST, locale, division by zero and NaN. Money never uses binary floats.
- Data and state: no partial writes or lost updates; destructive or schema changes are reversible or guarded; handlers that may be retried are idempotent; shared state is safe under concurrency.
- Security: no secrets in code or logs; parameterized queries; escaped output; validated paths; never disable TLS or certificate checks; least privilege.
- Types and tooling: never weaken types (any, unchecked casts, ignore comments) or disable lint rules to make code pass.
- Tests: non-trivial logic gets a test covering at least one boundary case and one failure case; every bug fix gets a regression test. Never delete, skip or loosen a test to make it pass. Run the relevant tests or type-checks before saying done.
- Behaviour: keep public APIs, existing validation and error handling when moving or refactoring code. UI keeps accessibility (labels, roles, focus, contrast, touch targets).
- Performance sanity: no quadratic work on unbounded data, N+1 queries, unbounded memory or queues, or blocking work on the UI thread.`

const MARKERS = `Mark a deliberate shortcut with a comment \`lean-debt: <the limit>; upgrade when <trigger>\`. An intended exception to the rules above needs \`lean-ok: <reason>\` on that line; the lean guard flags anything else it finds.`

const STRICT = `Strict: before finishing a non-trivial change, list in your reply the boundary and failure cases you handled and the test that covers each. Code changes come with test changes, or a one-line reason why none applies.`

const REPLY = `Reply briefly: what changed, how you verified it, and one line on what you skipped or could not verify.`

export function systemRules(level: Level): string | undefined {
  if (level === 'off') return undefined
  const ladder = level === 'lite' ? LADDER_LITE : LADDER_FULL
  return [`# Lean code (lean plugin, level ${level})`, ladder, NEVER_CUT, MARKERS, ...(level === 'strict' ? [STRICT] : []), REPLY].join('\n\n')
}

/** The shorter form appended to a coding subagent's task. */
export function subagentRules(level: Level): string | undefined {
  if (level === 'off') return undefined
  return [
    `<lean-rules level="${level}">`,
    'Write the least code that fully solves the task: reuse existing code, the standard library and installed dependencies first; no unrequested features or speculative abstractions.',
    'Never cut: handling of every failure path (no empty or log-and-continue catch, no unawaited promises); input validation where data enters; boundary values (empty, null, 0, negative, max, off-by-one, overflow, time zones, money as integers or decimals); security (no secrets, parameterized queries, TLS on); types and lint left on; tests with a boundary and a failure case, never weakened.',
    'Mark deliberate shortcuts `lean-debt: <limit>; upgrade when <trigger>` and intended exceptions `lean-ok: <reason>`. Run the relevant tests before reporting done, and say what you could not verify.',
    '</lean-rules>',
  ].join('\n')
}

export const LEVEL_NOTE: Record<Level, string> = {
  lite: 'lean level is now lite: prefer small solutions, keep every quality guarantee; no done-gate.',
  full: 'lean level is now full: least code that fully works, every quality guarantee, done-gate on.',
  strict: 'lean level is now strict: as full, plus list handled boundary/failure cases with their tests, and pair code changes with test changes.',
  off: 'lean is now off: its rules no longer apply.',
}

/** Agent types that only read or plan: they get no coding rules. */
export const READ_ONLY_AGENTS = new Set(['Explore', 'Plan', 'claude-code-guide', 'statusline-setup', 'web-fetch'])
