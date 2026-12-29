# Architecture

The installer and the workflow prompts exist. The hook script, state and enforcement are planned for Phase 3, so the workflow is currently guided by prompts only.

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
| Detector | `src/detect.ts` | Find the stack and its check commands |
| Config | `src/config.ts` | Defaults, model profiles, validation |
| Wizard | `src/wizard.ts` | Turn answers into a config |
| Templates | `src/templates.ts` | All installed text and Claude Code formats |
| Writer | `src/writer.ts` | Plan, merge, write and track files |

## Installed workflow

| Component | Responsibility | Uses a model |
|---|---|---|
| `CLAUDE.md` block | Say when to use the workflow | Read by the session |
| Skill | Explain how to orchestrate a run | Read by the session |
| Worker | Implement its assigned part of the contract | Yes |
| Tester | Add tests and look for bugs | Yes |
| Evaluator | Rate the work; has no edit tools | Yes |
| Scout | Locate relevant files | Yes |
| Hook script | Gate, state, scoring and enforcement | No |
| Memory files | Store decisions and lessons | Read selectively |

## Boundaries

- The config is the source of truth for models, limits and commands.
- Only the hook script changes run state. Agents report results; they don't declare a run passed.
- Agents exchange file paths and short reports, not full transcripts.
- The hook script reads a report from the handback call when present, and from the final message otherwise.
- `.crewloop/manifest.json` records a hash of what the writer wrote. A file that no longer matches was edited by the user and is left alone.
- The writer refuses paths that resolve outside the project.
- Agents never change the Git index.
- Project check commands come from the user's config, and the user confirms them during setup.
