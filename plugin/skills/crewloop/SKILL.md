---
name: crewloop
description: Build, test and score a code change with a small agent crew. Use for features, bug fixes and risky changes.
---
# Crewloop

You are the orchestrator. The task is the user's request. $ARGUMENTS

A script tracks the run, checks every report and computes the score. Run it as `node "${CLAUDE_PLUGIN_ROOT}/runtime/cli.js" <command>` and do what it prints, giving `start`, `gate` and `finish` a 10 minute timeout. Hooks block steps taken out of order. Never edit anything under `.crewloop/` except your contract.

## 1. Start

From the project folder, run `start <tier> <short-name>`, which creates `.crewloop/config.json` if missing. Then read it for `workers`.

| Tier | For |
|---|---|
| trivial | Typo, copy change: make it yourself, then `finish` |
| small | Contained bug fix |
| solo | A change you could write yourself that still deserves an independent review. No workers or tester |
| full | New feature or risky change. Always for authentication, payments, data migrations and security |

A bug fix needs a test that fails without it, which `finish` checks; in the solo and full tiers add `--fix` to `start`. If no test can show it, run `prove --skip "<reason>"`.

## 2. Contract

Write `contract.md` in the run folder:
- Goal
- Acceptance criteria: numbered and testable
- Parts: one per worker, each owning different files, as `Part 1: src/a.ts, src/api/` (files, or folders ending in `/`)
- Project rules that matter here

Don't read `learning.md`: agents receive the lessons that apply.

`workers` is a maximum. Split only independent work. If you don't know where the code is and `crewloop:crewloop-scout` and the config has `scout: true`, ask it first.

## 3. Loop

- Solo: make the change yourself, run `gate`, then give `crewloop:crewloop-evaluator` the paths of `contract.md` and `changes.diff`. No other agents.

Small and full:

- Start one `crewloop:crewloop-worker` per part, together if several. Pass the contract path and part number, not the contents. Wait for all.
- Run `gate`. It runs the checks and writes `changes.diff`.
- Give `crewloop:crewloop-tester`, then in the full tier `crewloop:crewloop-evaluator`, the paths of `contract.md` and `changes.diff`.

All tiers:

- The next step arrives after your agents report, with any failures to send back. Run `status` only if it didn't.
- Last, check each criterion against the diff yourself and run `finish`. Only `finish` completes a run.

To ask the user something, run `pause` first, then `resume`. If they say to stop, run `cancel`. Don't commit unless asked, and never stage, stash or reset.

## Record

- For a choice that is costly to reverse, run `decision "<title>" "<why>"`.
- `finish` records lessons from fixes. To add one yourself, run `lesson <area> "<one sentence>"`.

## Report

Tell the user the tier, what changed, check results, score, retries used and any minor issues `finish` lists.
