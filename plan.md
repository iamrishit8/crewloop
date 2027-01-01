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
| 5 | Token measurement | Done |
| 6 | Safe update and uninstall | Done |
| 7 | Reliable runs on real projects | Done |
| 8 | Stronger enforcement | Done |
| 9 | Lower cost | Next |
| 10 | Autonomous mode | |
| 11 | Claude Code plugin | |
| 12 | Measurement and tuning (uses Claude allowance) | |
| 13 | Manual checks and release (needs the owner) | |

Phases 7 to 11 are built and tested with scripts, without waiting for the owner. Everything that needs a person or a large amount of Claude allowance is in phases 12 and 13.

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
| Solo | A change the session could write itself that still deserves a review | Main session + gate + evaluator |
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

The wizard also offers **Economy** (Haiku tester, Sonnet evaluator) and **Quality** (Opus workers). We use model aliases, so projects follow new releases. Phase 12 tunes these starting choices.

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

## Phase 5: Token measurement

- [x] `crewloop stats`: tokens by run, agent and model
- [x] Benchmark of about 10 tasks across all three tiers
- [x] Compare one plain session, all agents on one model, and Crewloop's routing
- [x] CI limit on the size of installed prompts

**Main metric:** tokens and cost per *accepted* task, so cheap failures don't look efficient.

**Exit:** routing costs less than running every agent on the top model, with no drop in pass rate. Results are published, including where a plain session wins. Met: see `benchmark.md`. Tuning moved to Phase 12.

## Phase 6: Safe lifecycle

- [x] `crewloop update` that keeps user edits
- [x] `crewloop doctor` that finds broken or outdated setups, including linters or formatters that check `.crewloop/`
- [x] `crewloop config` to change agents and models
- [x] `crewloop uninstall` that removes only what we added
- [x] MIT license, contribution guide, issue templates, project graph

**Exit:** install, edit, update and uninstall leave the user's own content intact.

## Phase 7: Reliable runs on real projects

- [x] Baseline check: run the gate when a run starts, and don't blame workers for checks that already failed
- [x] Failure severity: only serious failures use a retry; minor ones go in the final report
- [x] Custom checks: run any named command in the config, such as `build` or end-to-end tests
- [x] Compare against the commit the run started from, so work committed during a run stays in the diff
- [x] Run history: record what each stage caught, and show it in `stats`

**Exit:** automated tests show that a project with an already failing test can finish a run, a minor failure uses no retry, a custom check can fail the gate, and work committed mid-run is still reviewed.

## Phase 8: Stronger enforcement

- [x] Proof of a fix: a script checks that the new test fails on the old code and passes on the new, without touching the user's working tree or Git index
- [x] File ownership: a hook blocks workers from editing files outside their part, and the tester from editing source code
- [x] Say in the docs what this cannot stop, such as edits made through shell commands

**Exit:** automated tests show that a fix whose test also passes on the old code is sent back, and an edit outside an agent's files is denied.

Added later: in real sessions agents edit through `Bash`, which the edit hook never sees, so the gate and the tester's stop also check what changed.

## Phase 9: Lower cost

- [x] Solo tier: the main session writes the code, then the gate and one independent reviewer check it
- [x] Fewer orchestration turns: scripts hand over the next step, so `status` isn't needed after every agent
- [x] Token budget per run: pause and ask the user when it is exceeded. First decide how to count tokens, since decision 030 keeps transcripts out of the installed workflow

**Exit:** all three work in automated tests, and installed prompts stay within their size limit. Savings are measured in Phase 12, and none are claimed before then.

## Phase 10: Autonomous mode

Crewloop works through a list of tasks by itself. A script starts a new `claude -p` session for each task, so no task inherits a long context (decision 033). Needs the token budget from Phase 9.

- [x] Check the current docs: permissions for unattended runs, reading context size from a headless session, and whether the usage percentage can be read there at all
- [x] Task list: turn a goal into small tasks that the user approves before anything runs
- [x] Runner script: one session per task, each running the normal Crewloop loop, committing on its own branch
- [x] Handoff file: what is done, what was learned and what is next, passed to each new session
- [x] Context limit: if a task reaches the configured share of the context window (default 35%), write the handoff and continue it in a new session
- [x] Controls: `pause` stops after the current step, `stop` after the current task, `resume` continues, `cancel` ends now
- [x] Limits: maximum tasks, stop after repeated failures, and permissions the user granted in advance. It never runs without a limit
- [x] Usage: when the limit is reached, wait for the reset and continue. Stop at a chosen percentage only if it can be read reliably

**Exit:** with a stand-in for `claude`, automated tests show that a task list runs to completion in separate sessions, a handoff carries over, and pause, stop, resume, cancel and each limit work. Real unattended runs are tried in Phase 13.

## Phase 11: Claude Code plugin

- [x] Check the current plugin docs, and decide how a plugin and `npx crewloop init` share one source
- [x] Package the skill, agents and hooks as a plugin
- [x] Make `doctor` detect a project that has both installed

**Exit:** the plugin passes Claude Code's own validation, and both ways of installing give the same workflow.

## Phase 12: Measurement and tuning

Uses Claude allowance, so ask the owner before each benchmark. The first one used up a 5-hour limit.

- [x] Independent code review of the work since 0.1.0
- [x] Fix what the review of those fixes left: files the gate flags must not become exempt from the freshness checks, and a gate with unexplained changes must not pass; carry the `dropped` warning when a run moves; autonomous mode in a subfolder must not commit changes outside it; recompute unbuilt parts at `gate` and `status`
- [ ] Harder benchmark tasks that a plain session sometimes fails, with several runs of each (five multi-file tasks built; a plain session passed all of them)
- [x] Compare plain, solo, and the full crew
- [ ] Tune models, effort, prompts and tier rules from the results
- [x] Publish the new results, and correct the README if they change what it says

**Exit:** the results show which tier is worth its cost for which kind of task, and the defaults follow them.

## Phase 13: Manual checks and release

Needs the owner.

- [x] Publish 0.1.0 to npm
- [ ] Publish the current version to npm with the authenticator code. 0.3.0 is ready: run `npm publish`. Until then the README and web page describe commands npm doesn't have. Afterwards, remove the "not on npm yet" notes from the web page and date the version in it and in the changelog
- [ ] Find why two autonomous mode tests failed once on Windows with Node 22 (a session ended with its run still open; a rerun passed). Unconfirmed guess: replacing `state.json` fails while the runner reads it
- [ ] Try it on several real projects
- [ ] Try it in interactive sessions, and in real sessions on Windows and Linux
- [ ] Check that each agent's `effort` setting takes effect
- [ ] Follow only the README as a new user, from `npx crewloop init` to a finished run
- [ ] Record the demo for the README
- [ ] Final pass on the docs, web page and project graph

**Exit:** a new user goes from `npx crewloop init` to a finished run using only the README.

---

## Main risks

| Risk | Response |
|---|---|
| Claude never starts the workflow for a task | Clear `CLAUDE.md` rule plus a `/crewloop` command. Hooks enforce runs that have started; they cannot guarantee every task starts one |
| Multiple agents cost more than one session | It does on small tasks (`benchmark.md`). Phase 9 cuts the cost and Phase 12 measures it |
| Claude Code changes its hooks or agent format | Keep that code in one adapter; `doctor` checks versions |
| The evaluator is too generous | Fixed criteria, required evidence, and a benchmark with known bugs |
| Similar tools exist | Lead with enforcement, memory and published token results |

## After v1

Support for Cursor, Codex and others; custom roles; shared workflow presets.
