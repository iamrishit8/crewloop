# Architecture

The installer, its update, check and removal commands, the enforced loop, project memory, run history and token statistics all exist.

## Overview

Crewloop has two parts:

1. **Installer:** the npm CLI. It runs when a user sets up, updates or removes Crewloop.
2. **Installed workflow:** files in the user's project that Claude Code reads and runs. They work without the npm package.

```
npx crewloop init
   → detect project → ask questions → plan changes → write files
                                                        ↓
                          Claude Code ← agents, skill, hooks, config
```

## Installer

| Component | File | Responsibility |
|---|---|---|
| Commands | `src/cli.ts`, `src/bin.ts` | Parse input and report errors |
| Init | `src/init.ts` | Run detect, ask, plan, confirm, write |
| Update | `src/update.ts` | Reapply the saved config |
| Config command | `src/configure.ts` | Change settings, then regenerate |
| Doctor | `src/doctor.ts` | Report faults without writing |
| Stats | `src/stats.ts` | Show what each run caught, from run state, and total its tokens from Claude Code's transcripts |
| Uninstall | `src/uninstall.ts` | Remove what was added, after confirming |
| Detector | `src/detect.ts` | Find the stack and its check commands |
| Config | `src/config.ts` | Defaults, model profiles, validation |
| Wizard | `src/wizard.ts` | Turn answers into a config |
| Templates | `src/templates.ts` | All installed text and Claude Code formats |
| Writer | `src/writer.ts` | Plan, merge, remove, write and track files |

## Installed workflow

| Component | Responsibility | Uses a model |
|---|---|---|
| `CLAUDE.md` block | Say when to use the workflow | Read by the session |
| Skill | Explain how to orchestrate a run | Read by the session |
| Worker | Implement its part of the contract | Yes |
| Tester | Add tests and look for bugs | Yes |
| Evaluator | Rate the work; has no edit tools. The only agent in a solo run | Yes |
| Scout (optional) | Locate relevant files | Yes |
| `runtime/cli.js` | Start, gate, finish, pause and cancel runs | No |
| `runtime/hook.js` | Order stages, keep agents to their files, read reports, hand over the next step, block early stops | No |
| `runtime/rules.js` | Scoring, retries and the next step | No |
| `runtime/checks.js` | Baseline and gate (built-in and custom checks), diff, tree fingerprint and file snapshots | No |
| `runtime/proof.js` | Check that a fix's changed tests fail on the starting code, in a temporary copy | No |
| `runtime/ownership.js` | Read the contract's `Part` lines, match paths to them and resolve where an edit would land | No |
| `runtime/tokens.js` | Read token use from Claude Code's transcripts (also for `stats`) and pause a run over its budget | No |
| `runtime/state.js` | Run state and locking | No |
| `runtime/memory.js` | Record, merge, cap and select lessons; append decisions | No |
| Memory files | Store decisions and lessons | Only matching lessons reach agents |

The runtime is written in `src/runtime/`, compiled, and copied into `.crewloop/runtime/`. It imports only Node built-ins.

## Boundaries

- The config is the source of truth for models, limits and commands.
- Only the runtime changes run state, in `.crewloop/runs/<id>/state.json`. Agents report results; they don't declare a run passed.
- Agents exchange file paths and short reports, not full transcripts.
- The hook reads a report from the handback call when present, and from the final message otherwise.
- A passed stage stores a fingerprint of the content changed since the run's starting commit, so later edits invalidate it and committing alone does not.
- File ownership is held twice: the hook refuses edit tools, and file snapshots catch what shell commands changed, after the fact.
- A hook error lets Claude continue. Failing open is preferred to trapping the user.
- `.crewloop/manifest.json` records a hash of what the writer wrote. A file that no longer matches was edited by the user and is left alone.
- The writer refuses paths that resolve outside the project.
- Agents never change the Git index.
- Claude Code's transcript format is internal and may change. One parser, `runtime/tokens.js`, reads it: for `stats`, and in the installed workflow only when a token budget is set. Anything it can't read counts as no tokens, so it never blocks.
- Project check commands come from the user's config, and the user confirms them during setup.
