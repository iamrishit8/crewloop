# Decisions

Newest last. Don't rewrite old entries; add a new one that replaces them.

## 001: Name the project `crewloop`
2026-12-29. A crew of agents loops until the work passes. The npm name had no existing package when checked. It is not reserved until we publish.

## 002: Support only Claude Code in v1
2026-12-29. Enforcement depends on its hooks and subagents. Platform-specific code stays in one adapter so other tools can follow.

## 003: Run inside the user's session
2026-12-29. The main session is the orchestrator, so it can talk to the user and needs no API key. A separate runtime would give more control, but is a much larger product.

## 004: Enforce with hooks, guide with prompts
2026-12-29. Models can skip written instructions. Hooks can block a run from finishing early. They cannot guarantee that every task starts a run.

## 005: Match the crew to the task
2026-12-29. Every subagent loads its own context, so running all of them for small changes wastes tokens. We use three tiers and treat the worker count as a maximum.

## 006: Route models by role and escalate on failure
2026-12-29. Sonnet builds and tests, Opus evaluates, and workers move to Opus only for the final retry. These are starting assumptions for Phase 5 to test.

## 007: Let code do the mechanical work
2026-12-29. Scripts run checks, total scores and count retries. This costs no model tokens and gives consistent results.

## 008: Pass at 80/100 with 3 retries
2026-12-29. Both are configurable. Critical bugs and unmet criteria fail a run regardless of score.

## 009: Do not credit Claude in commits or PRs
2026-12-29. Owner's rule. Set in `CLAUDE.md` and `.claude/settings.json`.

## 010: Generate the Graphify graph at the end
2026-12-29. It documents how this repo was built. It is not a dependency or a feature for Crewloop users.

## 011: Platform behaviour we rely on
2026-12-29. Checked with `scripts/platform-check` on Claude Code 2.1.358, macOS, headless sessions, in default and auto mode.

| Behaviour | Result |
|---|---|
| `SubagentStop` can block a worker | Yes, in both modes |
| `Stop` can block the main session | Yes, in both modes |
| A per-call `model` overrides the agent's model | Yes |
| `SendMessage` resumes a worker with its context | Yes, in the background |
| `omitClaudeMd` hides `CLAUDE.md` | Yes, confirmed against a control agent in default mode |
| Where a report appears | Default mode: `last_assistant_message`. Auto mode: a `SubagentHandback` tool call |

Not checked: interactive sessions, real sessions on Windows or Linux, the `effort` field, and Claude Code's cap on repeated stop-hook blocks.

## 012: Read reports from the handback call first
2026-12-29. In auto mode a report is sent through `SubagentHandback`, and the docs say `last_assistant_message` may then hold different text. The hook uses the handback message when there is one, and `last_assistant_message` otherwise.

## 013: Validate every report, not only the first
2026-12-29. A blocked worker in auto mode resent the same report unchanged. The hook therefore checks each attempt, with a limit so it cannot loop forever. In default mode the orchestrator received only the reply written after the block, so a block reason must ask for the complete report again.

## 014: Let the session wait for running agents
2026-12-29. Resumed workers run in the background, and `Stop` fires while the orchestrator waits for them. The hook allows that stop when `background_tasks` lists a running Crewloop agent, and enforces stages only when nothing is running.

## 015: Use TypeScript 6 and Node 22.12+
2026-12-29. The lint tooling does not support TypeScript 7 yet. Commander requires Node 22.12.

## 016: Merge `settings.json` when hooks arrive
2026-12-29. Its only use is installing hooks, so the merge moves to Phase 3. This replaces part of the Phase 2 plan.

## 017: Track ownership with a manifest
2026-12-29. A stored hash of each written file tells our unchanged files from user edits. `config.json` is the exception: it holds the wizard's answers and is rewritten to match them.

## 018: Never touch the Git index
2026-12-29. A real run saved the diff with `git add -N` and `git reset`, which would unstage the user's work. The skill now names read-only commands, and a test guards the rule.

## 019: Run only inside the user's Claude Code chat
2026-12-29. Owner's requirement, confirming decision 003: no Claude API and no API keys. The `claude -p` sessions in `scripts/` are for developing Crewloop and are not part of the product.

## 020: A script decides what is complete
2026-12-29. The runtime runs the gate, parses reports, computes scores and counts retries. Only `finish` marks a run done. This also shortens the skill.

## 021: Fingerprint the tree instead of trusting order
2026-12-29. Each passed stage records a hash of the diff and untracked files, so an edit by anyone makes it stale. Without Git, only a new worker report resets the stages.

## 022: The script writes the diff
2026-12-29. No prompt asks a model to run Git commands for the diff, which removes the cause of decision 018.

## 023: Add no permission rules
2026-12-29. Pre-approving the runtime would let the gate run whatever is in `config.json` without a prompt. Users choose whether to allow it.

## 024: Enforcement has limits
2026-12-29. A model can cancel a run, and after three stalled stops the session ends with the run paused. Never trapping the user matters more than forcing completion. Real runs showed both the blocking and the pause working.

## 025: Hooks supply lessons to agents
2026-12-29. `SubagentStart` adds matching lessons to each agent, so the orchestrator never reads `learning.md`. Matching is by shared words: it costs no tokens but can miss a lesson phrased differently.

## 026: Only proven fixes become lessons
2026-12-29. A lesson needs a failure, a fix and a finished run. A real run recorded two conflicting lessons because its first fix was wrong, so only the last one per area is now kept. Conflicts across runs are still possible.

## 027: Users exclude `.crewloop/` from their own linters
2026-12-29. Installing on this repo showed that linters check the copied scripts. A file cannot reliably exempt itself, so `init` says so and `doctor` will check.

## 028: Commit the installed copy in this repo
2026-12-29. We use Crewloop as a user would, so `.claude/` and `.crewloop/` are committed. Refresh them with `init` after changing templates or runtime code.

## 029: Uninstall removes only what it can recognise
2026-12-30. A file is removed if it matches the manifest or what this version installs; anything else is kept and listed. Invalid `settings.json` stops the whole uninstall, so hooks never point at deleted scripts.

## 030: Read token use from Claude Code's transcripts
2026-12-30. They are the only record of tokens per agent. The format is internal to Claude Code, so only the `stats` command reads it, and it skips what it doesn't understand. It reports tokens rather than money, because a built-in price list would go stale.

## 031: Keep the model defaults and publish the cost
2026-12-30. In the first benchmark, routing cost 43% less than running every agent on Opus, but 1.85 times as much as a plain session, with all three passing 10 of 10 (`benchmark.md`). The tasks were too easy to measure quality, so prompts and tier rules stay as they are until a harder set can show the effect of a change. The README says what was measured.

## 032: Build first, then measure, then check by hand
2026-12-30. Owner's request. Phases 7 to 10 can be finished with automated tests alone. Benchmarks and tuning wait for Phase 11, and anything that needs a person waits for Phase 12. The risk is that problems only real use can show are found late, so publishing and trials may be brought forward. This moves the tuning planned for Phase 5 and replaces the old Phase 7.

## 033: Allow separate `claude -p` sessions for autonomous mode

Owner's decision. Autonomous mode may run a script that starts a new claude -p session per task, so each task has fresh context; a chat cannot clear or replace itself. This is an exception to decisions 003 and 019 for autonomous mode only. There is still no API key and no Agent SDK. It runs unattended, so it needs permissions granted in advance and hard limits. It is Phase 10 in `plan.md`; the plugin, measurement and release phases move to 11, 12 and 13, so earlier entries use the old numbers.

## 034: Excuse an already failing check as a whole
2026-12-30. A check that failed when the run started doesn't fail the gate until it has passed once. Comparing individual failures would need a parser for every test runner, and comparing raw output is unreliable. The cost is that new failures inside that check pass the gate, so the tester and evaluator get the starting output to compare against.

## 035: Read transcripts in the installed workflow only for a token budget
2026-12-31. A budget needs token counts during a run, and transcripts are the only source. This narrows decision 030: the runtime now reads them too, through one parser shared with `stats`, but only when `tokenBudget` is above 0. It counts input, cache write and output tokens; cache reads are cheap and would swamp the rest. It fails open, so a format change silently removes the limit rather than stopping anyone's run.

## 036: The autonomous runner trusts run state, not the session
2026-12-31. A task is committed only if its own Crewloop run ended `done`, whatever the session says or how it exits. A task that needs another session keeps that run, moved to the new session ID, because a fresh run would take the earlier session's changes, and any check they broke, as the starting point. For the same reason the runner stops rather than retrying over changes no run covers. Settings and the task list are read once, at approval, so a session can't widen its own limits. Limits of this: sessions may edit files and run the project's checks, so the allowed tool list is not a sandbox.

## 037: Generate the plugin from the installed workflow and commit it
2026-12-31. A plugin is installed straight from a Git repository, so its files must be in it. `npm run plugin` builds them from the templates and compiled runtime, and a test fails when they are stale, so there is no second copy to edit. Where a project has both installs, the project's wins: its files are the ones the team sees and has configured. The cost is that plugin users get balanced models whatever their config says, apart from the last retry, because agent frontmatter is fixed.

## 038: The autonomous runner checks what it commits and what it was allowed
2027-01-01. Decision 036 overstated two things. A run ending `done` says nothing about changes made afterwards, so the runner commits only if the tree still matches the fingerprint that passed the gate. Reading settings once did not stop a session rewriting the checks, hooks or permissions on disk, so the runner records the config, runtime and Claude Code settings at approval and stops if they change. Trivial runs are refused, as nothing reviews them. Limits: this detects changes rather than preventing them, a session's commands can reach anything the user can, and changes outside the project folder, in a larger repository, are not in the fingerprint.

## 2027-01-01: Keep the defaults after the harder benchmark

Plain, solo and full all passed every task, so the results give nothing to tune against: they show cost (solo 1.65x, full 1.83x a plain session) but not quality. Models, prompts and tier rules stay until a task set that a plain session fails can show the effect of a change.
