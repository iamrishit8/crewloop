# Architecture

Planned design. So far only the CLI entry point exists (`src/bin.ts`, `src/cli.ts`); each phase updates this file.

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

| Component | Responsibility |
|---|---|
| Commands | Parse input and report results |
| Detector | Find the stack and its check commands |
| Wizard | Turn answers into a config |
| Templates | Turn a config into file contents |
| Writer | Preview, merge, write and track files |
| Claude Code adapter | Own all platform-specific formats |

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
- The writer records what it created, so update and uninstall can leave user content alone.
- Project check commands come from the user's config, and the user confirms them during setup.
