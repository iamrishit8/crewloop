# Changelog

## 0.3.0 (not yet published)

- Fixed: a file that changes while the checks run no longer passes the gate or becomes permanently ignored. The gate asks to be run again, without using a retry, and ignores the file once the checks write it twice.
- Fixed: `gate` and `status` recheck which parts are built against the contract as it is now, a run moved to a new session keeps its dropped-report warning, and autonomous mode in a subfolder of a repository commits nothing outside it. Run `update` to get these.
- Fixed, autonomous mode: nothing is committed if the code changed after the gate passed, a run stops if the config, runtime or Claude Code settings change after approval, trivial runs don't finish a task, a usage warning no longer counts as the limit, and checks joined with `&&` get a permission rule for each part.
- Fixed: `init` and `update` refuse to write through a dangling link out of the project, and `uninstall`, `update` and `init` refuse while an autonomous runner is working.
- Claude Code plugin: `/plugin install crewloop --marketplace iamrishit8/crewloop` gives the same loop without running `init`; the first run writes a default config. A project with `init` keeps using its own hooks, and `doctor` warns if both are present. Run `update` so the project's hooks know the plugin's agent names.
- Autonomous mode: `auto plan` writes a task list, and `auto run` works through it, one `claude -p` session per task, committing on its own branch, with `pause`, `stop`, `resume` and `cancel` and limits on tasks, sessions, time, context and usage. `auto resume` allows a run over its token budget one more. Real unattended runs are not yet verified. Run `update` so `.crewloop/auto/` is ignored by Git.
- Fixed: `gate` now says a blocked or unreadable-report warning before the next step, another agent starting keeps the unreadable one, and `resume` names a run it takes over from another chat. Run `update` to get it.
- Token budget per run: set `config tokenBudget <tokens>` and a run that uses more pauses and asks you. Off by default. It is checked between steps, so one agent can overshoot, and it relies on Claude Code's internal transcript format. Run `update` to get it.
- Fixed: `status` and the Stop hook now warn of a blocked worker, another agent starting no longer drops that warning, hand-overs already stated aren't repeated, and a finally rejected report now hands over the next step.
- Fewer orchestration turns: hooks hand the session the next step when its agents report, so `status` is only a fallback. Seen working in real sessions with background agents; the foreground path is only tested with simulated events. Run `update` to get the new hooks.
- A tester that changes source files now keeps its own serious failures too, and the file list names at most 10.
- File ownership now checks what changed, so shell edits are caught: a gate fails on files outside every part, and a tester that changes source is sent back (Git projects). It cannot catch a worker editing another worker's part, a change reverted before the check, or git-ignored files. Run `update` to get it.
- Fixed: a solo run could repeat a failing proof without ever escalating, an ignored second review overwrote the notes, a checkbox `Part` line was skipped, and an over-long path in a `Part` line crashed.
- Solo tier: your own session writes the code, then the gate and one independent reviewer check it. No workers or tester. Run `update` to get it.
- File ownership: a `Part` line that can't be read now turns enforcement off with a warning instead of being skipped, and an existing folder no longer needs a trailing slash.
- File ownership: a hook denies workers edits outside their part of the contract, the tester edits to anything but test files, and Crewloop agents edits under `.crewloop/`. It cannot stop edits made through shell commands, and a worker's part is chosen by its first edit. Run `update` to get the new hook.
- Proof of a fix: in small runs, and full runs started with `--fix`, `finish` checks that the changed tests fail on the starting code. `prove --skip "<reason>"` turns it off for a run. A failure unrelated to the bug, such as a missing import, still counts as proof, and editable installs can still point at the new code.
- Run history: `stats` shows what the gate, tester and evaluator caught in each run, the minor issues and checks still failing from the start, with totals over several runs. `--json` includes them.
- Failure severity: only serious failures use a retry. Minor ones, and a passing evaluator's suggested fixes, are listed by `finish`.
- `start` names checks that could not run to completion.
- Baseline check: checks run when a run starts, and those already failing don't fail the gate until they have passed once. New breakage inside them isn't caught.
- Custom checks: the gate runs any named command in the config, such as `build` or end-to-end tests. Set one with `config commands.<name> "<cmd>"`.
- Runs compare against the commit they started from, so work committed during a run stays in the reviewed diff.
- All checks in one gate run share a 9 minute budget, so a slow gate fails instead of being killed.

## 0.2.0 (2026-12-30)

Never published to npm; included in 0.3.0.

- `stats`: tokens by run, agent and model.
- `update`: reapply your saved settings.
- `doctor`: find a broken or outdated setup.
- `config`: change settings, including one value at a time.
- `uninstall`: remove what Crewloop added.
- A published [benchmark](benchmark.md) against a plain session.

Run `npx crewloop@latest update` in projects set up with 0.1.0.

## 0.1.0 (2026-12-29)

First release: `init`, the enforced build, test and evaluation loop, and project memory.
