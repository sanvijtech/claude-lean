# lean

**The least code that fully works, without trading away quality.**

lean is a Claude Code plugin that makes Claude write small, focused changes (reuse before writing, standard library before dependencies, no speculative abstractions). It also enforces the things "less code" must never cost you: error handling, input validation, boundary values, security, honest types and real tests.

Rules alone are a request, so lean adds two checks that act on what Claude actually does:

- **Edit guard.** Every Edit/Write is scanned. A swallowed error, silenced type checker, skipped test or disabled TLS check is reported to Claude right after the edit.
- **Done-gate.** Claude can't end a turn that changed code without running tests, a type-check or a build, or that leaves guard flags unresolved. It gets one prompt to fix that or explain why.

## Why lean over Ponytail

Ponytail popularised the "lazy senior dev" ladder, and lean keeps that ladder. What lean adds:

| | **lean** | Ponytail 5.3 |
| --- | --- | --- |
| Error handling | Every failure path of I/O, network, database, files, parsing, processes and async work. No empty catch, no log-and-continue, no unawaited promises. | Protects "error handling that prevents data loss". |
| Boundary values | Explicit checklist: empty, null, 0, 1, negative, min/max, overflow, off-by-one, duplicates, huge input, unicode, time zones/DST, locale, division by zero, NaN, money without floats. | Not in its "never cut" list. |
| Tests | A boundary case and a failure case for non-trivial logic, a regression test for every bug fix, never weakened. The guard catches `.skip`, `.only` and deleted assertions. | "One small test or assert" for non-trivial logic. |
| Checks on Claude's edits | **Edit guard** scans every edit (20+ rules across 10+ languages) and reports problems immediately. | Not part of Ponytail: its hooks load the skill and track its mode, and its band shows usage. |
| Checks before finishing | **Done-gate**: no "done" with untested code changes or unresolved flags. | Not part of Ponytail. |
| Subagents | Coding subagents get the rules in their task; read-only ones (Explore, Plan) don't pay for them. | Subagent-start hook. |
| Shortcuts and exceptions | `lean-debt: <limit>; upgrade when <trigger>` for shortcuts, listed by `/lean debt`, with bare TODOs flagged. An intended exception needs `lean-ok: <reason>` on the line, so reviewers see the reason. | `shortcut:` comments for shortcuts. |
| Runtime | Runs inside Claude Code as a hooks module. No Node.js, no scripts, no network calls. | Hooks run `node`; Node.js must be on your PATH. |

Ponytail column per its README, SKILL.md and hooks file, as of December 2026.

## What the guard catches

Each rule fires only when an edit **adds** the pattern (existing code isn't re-flagged), and never on a line marked `lean-ok: <reason>`.

| Area | Rules |
| --- | --- |
| Errors that disappear | empty `catch {}`, catch that only logs, `.catch(() => {})`, `except: pass`, bare `except:`, Swift `try?`/`try!` statements, Go `_ = f()`, Rust `.unwrap()`/`.expect()` |
| Checks switched off | `@ts-ignore`, `as any`, `: any`, `# type: ignore`, `# noqa`, `eslint-disable`, `@SuppressWarnings`, `swiftlint:disable`, `//nolint`, `#[allow]`, and others |
| Weakened tests | `.skip`, `.only`, `xit`, `fit`, `@pytest.mark.skip`, `@Ignore`/`@Disabled`, `t.Skip`, `XCTSkip`, `#[ignore]`, removed assertions |
| Security | TLS or certificate checks off, `eval` / `new Function` / `shell=True` / shell templates, SQL built from strings (tagged sql templates pass), `innerHTML` / `dangerouslySetInnerHTML` / `v-html` / the template `safe` filter, hard-coded secrets, MD5/SHA-1 on secrets |
| Correctness | money parsed as float, leftover `debugger` / `breakpoint()` / `pdb`, TODO/FIXME not tracked as `lean-debt` |

## Cost

The rules add about 770 tokens to the system prompt at the default level, cached like the rest of it, and about 220 tokens to each coding subagent's task. The done-gate adds a turn only when Claude tried to finish unverified or with open flags.

## Levels

```
/lean full     default: the ladder, every guarantee, guard and done-gate
/lean lite     gentler minimising; every guarantee and the guard, no done-gate
/lean strict   full, plus: list the boundary and failure cases handled and their tests; code changes need test changes
/lean off      nothing
```

The level is kept across sessions. A change applies from your next message.

## Commands

```
/lean          level and counts
/lean check    scan your uncommitted changes (git) with the guard's rules
/lean debt     list lean-debt markers in the repository
```

## Install

At the prompt of a terminal session:

```
/plugin install lean --marketplace sanvijtech/claude-lean
```

Answer `y` to add the marketplace, then pick the user scope so it applies to every project.

From a shell:

```
claude plugin install lean --marketplace sanvijtech/claude-lean
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `sanvijtech/claude-lean`, then Add plugin.

## Requirements

A Claude Code build that loads function-hooks plugins (2.1.3xx or later). Older builds ignore it: run `claude update` first.

## Development

```
claude plugin validate .
claude plugin test .
```

The guard's rules live in `hooks/guard.ts`, the prompt text in `hooks/rules.ts`.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
