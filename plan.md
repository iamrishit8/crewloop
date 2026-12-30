# Crewloop: build plan

**Goal:** `npx crewloop init` installs a token-efficient agent workflow into any project. Work loops through build, test and evaluation until it passes, and the project remembers what it learned.

**v1 scope:** Claude Code only, running inside the user's normal session. No API keys and no separate runtime.

**How we ship:** one commit per feature, one push per phase. A phase is finished only when its exit criteria pass.

| Phase | Delivers | Status |
|---|---|---|
| 0 | Project docs and rules | Done |
| 1 | CLI skeleton and platform checks | Done |
| 2 | Setup wizard and agent templates | Done |
| 3 | Enforced workflow loop | Done |
| 4 | Project memory | Done |
| 5 | Token measurement and tuning | Measured; tuning open |
| 6 | Safe update and uninstall | Done |
| 7 | Public release | Demo and trials open |

## Default workflow

```
Request → Orchestrator: choose tier, write contract
            → Workers → Gate (script) → Tester → Evaluator → Orchestrator: final check → Done
                 ↑________|_______________|__________|______________|
                    failures only, max 3 retries, then ask the user
```

The orchestrator is the user's main Claude Code session. It picks the smallest tier that fits:

| Tier | Example | What runs |
|---|---|---|
| Trivial | Typo, copy change | Main session + gate |
| Small | Contained bug fix | 1 worker + gate + tester |
| Full | New feature, risky change | Up to the configured workers (default 3, at most 5) + gate + tester + evaluator + final check |

Changes to authentication, payments, data migrations or security always use Full.

## Token efficiency

This is a design constraint for every phase.

### Model routing (Balanced profile)

| Role | Model | Effort | Why |
|---|---|---|---|
| Orchestrator | User's session model | User's setting | Planning needs the full conversation |
| Scout (optional) | Haiku | Low | Finds files and returns paths, not contents |
| Worker | Sonnet | Medium | Most tokens are spent here |
| Worker, final retry | Opus | High | Used only when the cheaper model is stuck |
| Gate | None | None | Lint, types and existing tests are a script |
| Tester | Sonnet | Low | Writes missing tests and probes edge cases |
| Evaluator | Opus | Medium | Hard judgement, but small input and output |

The wizard also offers **Economy** (Haiku tester, Sonnet evaluator) and **Quality** (Opus workers). We use model aliases, so projects follow new releases. Phase 5 tests these starting choices.

### Rules

1. **Use scripts before models.** Code runs the gate, adds up scores, counts retries and tracks state.
2. **Fail early.** The tester runs only after the gate passes. The evaluator runs only after the tester passes.
3. **Pass paths, not contents.** Agents share a short contract file and a saved diff.
4. **Keep reports short.** Agents return a fixed format. Gate output contains only failures, truncated.
5. **Retry narrowly.** Send back only the failed items, and resume the same worker where possible to reuse its context.
6. **Load less.** Tester and evaluator skip `CLAUDE.md` (`omitClaudeMd`) and get only the tools they need. The full workflow lives in a skill that loads on demand.
7. **Parallelise only independent work.** The worker count is a maximum. Workers never own the same file.
8. **Cap everything.** Every agent has a turn limit, and every run has a retry limit.

## What gets installed

```
CLAUDE.md                       short managed block; existing content is kept
decisions.md                    decisions and the reasons for them
learning.md                     short, deduplicated lessons
.claude/settings.json           hooks, merged with existing settings
.claude/agents/crewloop-*.md    worker, tester, evaluator, optional scout
.claude/skills/crewloop/        full workflow instructions
.crewloop/config.json           agents, models, commands, limits
.crewloop/runtime/              enforcement scripts, no dependencies
.crewloop/runs/                 temporary run state, gitignored
```

## Scoring

The evaluator rates each area. Code calculates the total.

| Area | Weight |
|---|---|
| Meets the acceptance criteria | 40 |
| Correctness and edge cases | 25 |
| Code quality and fit with the codebase | 20 |
| Security | 15 |

A run passes at **80/100**. An unmet criterion or a critical bug fails it regardless of score.

---

## Phase 0: Foundation

- [x] Confirm the needed Claude Code features are documented
- [x] Write `plan.md`, `CLAUDE.md`, `decisions.md`, `architecture.md`, `flow.md`
- [x] Turn off Claude attribution for this repo
- [x] Connect the GitHub repo and push

## Phase 1: CLI skeleton and platform checks

- [x] TypeScript package with build, lint and tests
- [x] `crewloop` command with `--help` and `--version`
- [x] CI on macOS, Linux and Windows
- [x] Check in a real session: hooks can block an agent, model override works, a resumed worker keeps its context
- [x] Check how hooks receive agent reports in normal mode and auto mode, since the docs describe different paths
- [x] Record results in `decisions.md`

**Exit:** CI is green, and every platform assumption is confirmed or has a fallback.

## Phase 2: Setup wizard and templates

- [x] Detect stack, package manager, and test, lint and type-check commands
- [x] Wizard: maximum workers, optional agents, model profile, pass score, retry limit
- [x] `--yes` for defaults and `--dry-run` to preview changes
- [x] Agent, skill and document templates
- [x] Safe writer: merge `CLAUDE.md`, never silently overwrite (`settings.json` moved to Phase 3)
- [x] Tests for empty, existing and already-configured projects

**Exit:** init works in a new and an existing project, running it twice changes nothing, and Claude Code loads the agents.

## Phase 3: Enforced workflow loop

- [x] Install the hook script and merge its hooks into `.claude/settings.json`
- [x] Run state: tier, stage, retries, contract, results
- [x] Gate that runs project commands and returns only failures
- [x] Report validation and score calculation, reading both report paths (decisions 012 and 013)
- [x] Hooks that stop a run from finishing with stages missing, while allowing waits on running agents (decision 014)
- [x] Failure routing, final-retry model upgrade, and handoff to the user at the limit
- [x] Clean pause and cancel, so hooks never trap the user
- [x] End-to-end tests: pass, gate failure, tester failure, low score, retry limit

**Exit:** a seeded bug is sent back and fixed, and an active run cannot be marked complete with a stage skipped.

## Phase 4: Project memory

- [x] Standard format for decisions and lessons
- [x] Record a lesson only when a failure taught something reusable
- [x] Deduplicate `learning.md` and cap its size
- [x] Give each agent only the lessons relevant to its task
- [x] Use Crewloop to build Crewloop from here on

**Exit:** a lesson from one run is supplied to a later related run, and `learning.md` stays under its cap.

## Phase 5: Token measurement and tuning

- [x] `crewloop stats`: tokens by run, agent and model
- [x] Benchmark of about 10 tasks across all three tiers
- [x] Compare one plain session, all agents on one model, and Crewloop's routing
- [ ] Tune models, effort, prompts and tier rules from the results (needs harder tasks; see decision 031)
- [x] CI limit on the size of installed prompts

**Main metric:** tokens and cost per *accepted* task, so cheap failures don't look efficient.

**Exit:** routing costs less than running every agent on the top model, with no drop in pass rate. Results are published, including where a plain session wins.

## Phase 6: Safe lifecycle

- [x] `crewloop update` that keeps user edits
- [x] `crewloop doctor` that finds broken or outdated setups, including linters or formatters that check `.crewloop/`
- [x] `crewloop config` to change agents and models
- [x] `crewloop uninstall` that removes only what we added

**Exit:** install, edit, update and uninstall leave the user's own content intact.

## Phase 7: Public release

- [ ] README with quick start and demo (quick start done; demo to record)
- [x] MIT license, contribution guide, issue templates
- [x] Run Graphify on the finished repo and commit the project graph
- [x] Final pass on `architecture.md` and `flow.md`
- [ ] Trial on several real projects
- [x] Publish to npm after owner approval (0.1.0; 0.2.0 awaits the publish code)

**Exit:** a new user goes from `npx crewloop init` to a finished run using only the README.

---

## Main risks

| Risk | Response |
|---|---|
| Claude never starts the workflow for a task | Clear `CLAUDE.md` rule plus a `/crewloop` command. Hooks enforce runs that have started; they cannot guarantee every task starts one |
| Multiple agents cost more than one session | Tiers, a worker maximum, and the Phase 5 benchmark |
| Claude Code changes its hooks or agent format | Keep that code in one adapter; `doctor` checks versions |
| The evaluator is too generous | Fixed criteria, required evidence, and a benchmark with known bugs |
| Similar tools exist | Lead with enforcement, memory and published token results |

## After v1

Support for Cursor, Codex and others; custom roles; shared workflow presets.
