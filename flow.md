# Flow

The flows work as described. Choosing the tier, writing the contract and the final criteria check are done by the orchestrator; the runtime enforces the rest.

## Installing

1. The user runs `npx crewloop init`.
2. Crewloop detects the stack and its test, lint and type-check commands.
3. The user chooses workers, optional agents, a model profile and limits, or accepts the defaults.
4. Crewloop shows the files it will create or change.
5. After confirmation, it writes them and records what it added.

Running `init` again uses the saved config as its defaults. Files you edited are kept unless you pass `--force`, which backs them up first. Turning off an optional agent removes its file if you haven't edited it.

## Installing as a plugin

1. The user installs `crewloop@crewloop` from the marketplace in this repository and restarts Claude Code.
2. Hooks do nothing in a project without `.crewloop/config.json`.
3. The first `start` there writes the default config with detected check commands, and `.crewloop/.gitignore`, overwriting nothing, and says what it wrote. It refuses in the home folder.
4. The run then behaves as below. Commands run `cli.js` from the plugin, and agents are named `crewloop:crewloop-*`; hooks of either install accept both names.

The plugin's `start` is told no project folder, so it uses the nearest folder, up to the repository's top, that has a config, and otherwise the current one. Run it from the folder Claude Code was started in, or the hooks won't see the run.

With both installs in a project, the plugin's hooks exit (`.crewloop/runtime/hook.js` exists and the project settings name it), and `doctor` warns when user, project or local settings enable the plugin.

## Changing and removing

- `update` reapplies the saved config without questions. Edited files are kept unless you pass `--force`; `--dry-run` previews.
- `config` asks the questions again from the saved values, and `config <key> <value>` sets one value without a terminal. Changing `profile` resets the models. Both regenerate the installed files.
- `doctor` writes nothing. It exits 1 when the workflow is broken (missing files, hooks or `CLAUDE.md` section, invalid config or settings), and only warns about outdated files or linters that check `.crewloop/`. In a project only the plugin set up, it checks the config and nothing else.
- `uninstall` lists what it will do and asks first. It removes unchanged installed files, its hooks, its section, run state, the autonomous task list and state, config and manifest, then empty folders. Edited files and notes stay (`--force` removes edited installed files after a backup, but never your notes). Backups stay. If `settings.json` is not valid JSON, or a path leads outside the project, nothing is removed.

## Measuring

`stats` finds each run's chat transcript and its agents' transcripts by session ID, and counts the model calls made between the run's start and end. It shows tokens only, not prices. Work done before `start` is not counted. Claude Code deletes old transcripts, and runs made on another computer have none.

Each time a failure is counted against a run, the run records it with the stage that found it (`gate`, `test`, `evaluate` or `proof`), including the failure that escalates it and a gate or proof failure found by `finish`. Repeating a check before a fix records nothing. `stats` shows these with or without a transcript, one line per catch, then the minor issues and any checks still failing from the start, and totals the catches per stage when it shows several runs. Runs saved before this have no history.

## Running a task

```mermaid
flowchart TD
    A[User request] --> B[Orchestrator chooses tier]
    B -->|Trivial| T[Edit in main session]
    T --> TG{Gate passes?}
    TG -->|No| T
    TG -->|Yes| Z[Done]
    B -->|Small or Full| C[Write contract]
    B -->|Solo| S[Write contract, edit in main session]
    S --> SG{Gate and reviewer pass?}
    SG -->|No| S
    SG -->|Yes| Z
    C --> D[Workers build]
    D --> E{Gate passes?}
    E -->|Yes| F{Tester passes?}
    F -->|Yes, Small| Z
    F -->|Yes, Full| G{Evaluator passes?}
    G -->|Yes| H{Final check passes?}
    H -->|Yes| Z
    E -->|No| R{Retries left?}
    F -->|No| R
    G -->|No| R
    H -->|No| R
    R -->|Yes| D
    R -->|No| U[Ask the user]
```

The retry limit also applies to the Trivial and Solo tiers.

### Solo

The main session writes the code, then runs the gate, then `crewloop-evaluator` reviews it with the same report and score as in the full tier. There is no worker or tester, and no final check stage is enforced. Failures go back to the main session. Each failed gate or review counts once: repeating it on unchanged code costs nothing (a failed proof counts every time, as reaching it again costs a review), and the reviewer is not started again on code it failed, so change the code first (Git projects). After the retry limit the run escalates.

## The gate

The gate runs type-check, lint and test, then every other non-empty command in the config, in config order. It stops at the first failure and names the check. All checks of one run share 540 seconds, so a slow gate reports a failure before the 10 minute tool timeout.

### Checks that already failed

`start` runs every check, without stopping at a failure, and records those that ran to the end and failed. Their output goes to `baseline.log` in the run folder. A check that timed out or couldn't start is not recorded. On Windows a missing command is recognised by cmd.exe's English message, so on non-English Windows it is treated as an ordinary failing check (`start` still names it as already failing).

A recorded check that still fails doesn't fail the gate: later checks run, the gate and `finish` say it is still failing (so a task to fix it isn't done), and `changes.diff` starts by naming it. Once it passes, it counts again.

What this cannot catch:

- New failures inside a check that was already failing. Only the check's exit status is used; comparing output is left to the agents.
- Code that was broken before `start`, including by an earlier run that was cancelled and restarted. That breakage is recorded as already failing.

## Proof of a fix

Small runs, and solo and full runs started with `--fix`, need proof. `finish` runs it after the gate passes, and that gate is the "passes on the new code" half.

1. Test files are paths changed or added since the starting commit that are under `test/`, `tests/`, `spec/` or `__tests__/`, or named `*.test.*`, `*.spec.*`, `*_test.*` or `test_*.py`. None added or changed fails the proof.
2. The starting commit is written to a temporary folder through a temporary index. Ignored `node_modules`, `.venv` and `vendor` folders are copied into it (cloned where the filesystem can), and links that name the repository by absolute path are pointed into the copy.
3. The `test` command runs there and must pass. This is the control.
4. The changed test files are copied in, deleted ones are removed, and the command runs again. It must fail.
5. The folder is removed.

A failed proof counts like any failure: it uses a retry, goes back to the worker and shows in `stats` as `proof`. It never blocks when nothing can be shown (no Git, no test command, a test check still failing from the start, a failing control, no time left, or a failed export): `finish` says why and lists it with the minor issues. `prove --skip "<reason>"` marks the open run as not needing proof. The gate and both proof runs share the 540 seconds.

It cannot tell why a test failed, so a missing import of new code counts as proof. Editable installs can still point at the new code, and scripts in a `.venv` name the real folder by absolute path, so a command run through them can use and change it. A link to somewhere outside the repository is kept as it is.

## What counts as changed

`start` records the current commit, or the empty tree before the first one. `changes.diff` and the change check compare the working tree with it, so work committed during a run is still reviewed, and committing alone doesn't send a stage back. Anything else that moves HEAD during a run, such as a pull or a branch switch, lands in the diff too. Runs saved by 0.2.0 have no starting commit and compare with HEAD. In a submodule or nested repository, its commit and the contents of its changed files count.

A gate moves an earlier test or review pass onto the code as it is after the checks only if every file that changed while they ran is one the checks are known to write. Otherwise that stage runs again.

A file not known to be written by the checks that changes while they run means the gate doesn't pass: it may be an edit the checks never saw. If no check fails, no retry is used, and the gate says to run again. If a later gate writes it again, even with the same content, it is the checks' own.

## The contract

A short file written before any code. It contains the goal, testable acceptance criteria, file ownership for each worker, and the project rules that matter. Every agent works from it.

## Which reports count

The start of each worker, tester and evaluator records its ID and the fingerprint. In Git projects:

- A report from an agent that did not start in this run, such as one left over from a cancelled run, is ignored.
- A tester or evaluator pass counts only if the stage before it held on the code the agent started on. An evaluator pass also needs the code unchanged when it stops, apart from files the checks write; a tester that changed anything but tests fails instead.
- A resumed agent that got no new start record can still report a failure, but its pass doesn't count, and the next step says to start a new one.

With `Part` lines in the contract, the build passes only when every part has a worker that reported done and no block is outstanding. A worker's part is the one its first edit claimed; one that claimed none counts for any part. A block ends when that worker reports done, or a worker started later does for the same part. Without `Part` lines, any worker's `done` passes the build.

## Handing over the next step

An accepted report from a worker, tester or evaluator (pass, fail or blocked) marks the run. The next `UserPromptSubmit`, or `PostToolUse` of the `Agent` tool, in the run's own session adds the next step, including the failures to send back, and clears the mark. Nothing is added while a worker of the run is still running. After a blocked report it says so first, rather than only telling the session to start a worker. A report that uses up the last retry hands over the escalation.

Starting an agent, or running a command that prints the next step, also clears the mark. A gate forgets running agents, so an interrupted worker holds back the step only until then.

This relies on the Claude Code docs: `UserPromptSubmit` also fires when a background agent reports back, and a background launch still triggers `PostToolUse`. The `UserPromptSubmit` path has worked in real sessions; the `PostToolUse` path is not yet verified, so the skill runs `status` when no step arrives.

A finally rejected report hands over the next step too, saying the report couldn't be read. `status` and the Stop hook give the same warnings as the hand-over, and what they or a denial state isn't repeated. An agent starting keeps an unsaid blocked warning until the next report. `status` after an escalation says it once.

## Token budget

`tokenBudget` in the config is off at 0, the default, and then no transcript is read. Otherwise it limits the input, cache write and output tokens (not cache reads) that the run's chat and agents have used since `start`, read from Claude Code's transcripts.

It is checked before a Crewloop agent starts, after an accepted report, and at the gate (`gate`, or a `finish` that fails). Over budget, the run is paused, agents are refused, and the message gives the tokens used and the budget and says to ask the user: `resume` or `cancel`. `finish` still works once every stage has passed, as it costs nothing more. `resume` allows one more budget on top of what is used, and from another chat it still counts the earlier chat.

In a chat with no open run, `status`, `resume` and `cancel` act on the newest paused run of any chat and say which one.

The budget is checked only between steps, so one agent, or a long stretch of your own session, can overshoot it. The transcript format is internal to Claude Code: with no transcript, or one Crewloop can't read, there is no limit and no error.

## Autonomous mode

`auto plan "<goal>"` starts one read-only session and writes its task list to `.crewloop/auto/tasks.md`. It won't replace an unfinished list without `--force`.

`auto run` needs Git, an installed Crewloop and a clean tree. It shows the tasks, branch, allowed tools and limits, and starts only after approval or `--yes`. It creates `crewloop/auto-<date>` (with a number if taken) and never pushes. The settings and the task list are read once, at approval.

For each task:

1. Write `handoff.md`: tasks done, the last session's `HANDOFF:` text, the next task.
2. Start `claude -p` with a new session ID, the task and the handoff, telling it to use the skill, not to commit and not to ask questions.
3. When the session exits, end whatever is left in its process group (not on Windows; a command that started a group of its own is missed too).
4. The task is done only if its Crewloop run ended `done`. Then commit everything in the project folder with a Conventional Commit and tick the task. Changes elsewhere in the repository are left uncommitted, with a warning, and the next task won't start over them.

The first run a task's session starts is that task's run. An escalated or cancelled run is never revived: the list stops, and `resume` won't revive it either; look at the changes, then `auto cancel`. When the task needs another session, an unfinished run is moved to the new session ID and set active, so its starting commit, baseline, checks and retries stay. A second run started for the same task doesn't count. If there are changes but no run, the runner stops, because a new run would treat them as already there.

| Event | What happens |
|---|---|
| Context (input and cache tokens of the latest main-session reply) passes `contextLimit` of the window | The session ends once no agent is working; the task continues in a new one. The window is 200,000 until Claude Code reports it |
| 5-hour usage at `usageLimit`, or status not `allowed` | The session ends at the next step; the runner waits for the reset (at most five times, at most 6 hours) and continues |
| Weekly usage at `usageLimit`, or paid overage | The session ends at the next step and the runner stops |
| No usage reported | It continues, and says usage can't be read |
| Session ends with the run not done, or passes `sessionMinutes` | One retry, then stop, leaving the changes uncommitted |
| The task's run escalated or was cancelled | Stop, without reviving it |
| `maxSessionsPerTask` or `maxTasks` reached, run over its token budget, branch changed, commit fails | Stop |

A step ends when no agent is working and the run's state has changed since the request. Sessions ended by pause or usage don't count against the task. Only workers, testers and evaluators count as working: a running `crewloop-scout` doesn't, so a context, pause or usage stop can end it mid-search, and the next session has to search again.

Controls are written to `.crewloop/auto/control`. `pause` ends the session at the next step and keeps the run. `stop` lets the current task finish. `cancel` kills the session and cancels its run, leaving changes in place. `resume` asks for approval again, stays on the list's branch, and accepts uncommitted changes only when a run covers the current task. Resuming after a stop gives the task its sessions again, and an approved resume gives a run over its token budget one more budget. `cancel` leaves a finished or escalated run as it is. If the list changes while approval is awaited, nothing runs. A second runner is refused while one is alive; a crashed one is detected by its process ID. Ctrl+C, closing the terminal or a kill signal ends the session with the runner. A runner killed outright can't do that, so the lock records the session's process ID and start time, and the next `run`, `resume`, `plan`, `status` or control ends the orphan. If it can't be shown to be the same process, or the session is gone and only its process group is left, it is reported and left.

## What is enforced

| Attempt | What happens |
|---|---|
| Start an agent with no open run | Denied |
| Start a Crewloop agent in a run over its token budget | Denied, and the run is paused |
| Start the tester before the gate passes, or the evaluator before the tester (solo: before the gate) | Denied |
| Start a worker or tester in a solo run | Denied, with the next step |
| Start the evaluator in a solo run on code it already failed | Denied (Git projects) |
| End the session with stages missing | Blocked; after three blocks with no progress, the run is paused and the user told |
| Send a malformed report | Sent back, at most twice; the stage stays unpassed |
| Change code after a stage passed, or while a tester or evaluator runs | That stage must run again (Git projects) |
| Report from an agent that did not start in this run | Ignored |
| A blocked worker, or a part with no worker that reported done | The build stays unpassed (contracts with `Part` lines) |
| Last retry without the stronger model | Denied |
| A worker edits a file outside its part | Denied, with its allowed paths |
| The tester edits a file that is not a test file | Denied |
| A Crewloop agent edits under `.crewloop/` | Denied |
| A file changed outside every part, by any means (small and full, Git projects) | The gate fails before its checks |
| The tester leaves a non-test file changed, by any means (Git projects) | Its report counts as a failure |

`pause` and `cancel` always work. Enforcement guards against skipped steps, not against a model that deliberately cancels a run or edits its state.

## File ownership

The contract has a line per worker, `Part <n>: <path>, <path>`, optionally as a list item and with backticks. A path is a file, or a folder ending in `/` or `/**`; there are no other globs. The hook reads the contract on every edit, during an active or budget-paused run of this chat only, and compares where the path really leads, through `..` and links. Paths outside the project are allowed.

A worker's first allowed edit claims the part holding that file, and later edits must stay in it. A path listed in two parts claims neither. Test files are the same ones the proof of a fix counts. With no contract, no `Part` lines, or one that can't be read, workers are not restricted and `gate` prints a warning in small and full runs. `gate` and `status` recheck which parts are built against the contract as it is then. Any line that starts like a part line (with a heading, list or bold marker) but can't be read counts as unreadable, except a heading with words after the number, such as `## Part 1 criteria`, for a part that has its own line. A listed folder that exists needs no slash. The tester and `.crewloop/` rules still apply.

Shell commands don't reach that hook, so in Git projects the result is checked too. `start` (small and full) and the start of each tester record a hash of every changed or untracked file.

- A gate compares against `start` before running the checks. A changed or deleted file in no part fails it, like any gate failure: add the file to a part, or ask the user before undoing it. Without readable `Part` lines there is no check.
- When the tester stops, any file it leaves different that is not a test file turns its report into a failure, with or without parts. Its test changes are then accepted by later gates, whether or not the report can be read. A tester that never stops has them accepted once, by the next gate or tester.
- Files the checks create or change at `start`, or in two gates, are exempt from then on. When the only files outside every part are ones that changed during an earlier gate, the checks run, and only those they don't write again fail.

Failures about these files tell the session to ask the user before undoing anything, and never to use `git checkout` or `git restore`, which destroy uncommitted work.

The gate cannot tell who changed a file, so your own edits, or a pull or branch switch during a run, are flagged too.

What this cannot catch:

- A worker editing another worker's part through the shell. Only the edit tools are held to one part.
- A change reverted before the check.
- Changes to files Git ignores, or to files the checks have written.
- A worker starting on the wrong part. Its part is chosen by its first edit, not by the number it was given.

## Severity

The tester marks each failure `serious` (breaks a criterion, wrong results, data loss, a crash or a security hole) or `minor` (everything else). Only serious ones fail the stage and go back to the worker; a failure with no severity counts as serious. A passing evaluator's `fixes` count as minor. `finish` lists the minor issues from each reviewer's last report as not fixed. Severity is the reviewer's judgement: no script checks it. Gate failures are always serious.

## Retrying

In crew runs:

1. Only failed items go back to the worker.
2. The first two retries resume the same worker where possible.
3. The third and final retry uses a fresh worker on a stronger model.
4. If that fails, the user gets a summary of what was tried and what still fails.

Every report is checked, including a resent one. The session may pause while an agent is still running; stages are enforced once nothing is running.

After any fix the gate runs again. The tester and evaluator recheck the failed items and anything the fix touched.

## Remembering

```
worker fixes a failure → LESSON line → run finishes → learning.md
learning.md + next contract → matching lessons → given to each agent as it starts
```

- A choice that is costly to reverse is added with the `decision` command.
- Lessons are kept only from fixes made after a failure, in runs that finished. Within one run, the last lesson per area wins.
- Similar lessons are merged and counted. The file holds 40; the least repeated, oldest one goes first.
- A starting worker, tester or evaluator gets at most five lessons that share words with the contract or the current failures.
- `lesson` records one by hand.
