# <img src="https://iamrishit8.github.io/crewloop/logo.svg" width="32" alt=""> crewloop

A self-checking agent crew for [Claude Code](https://claude.com/claude-code). Workers build, a tester tries to break it, an evaluator scores it, and failures go back until the work passes.

It runs inside your own Claude Code chat. No API key and no separate service. The optional [autonomous mode](#autonomous-mode) starts `claude -p` sessions for you.

> **Early release.** Tried on small tasks on macOS. In [two benchmarks](https://github.com/iamrishit8/crewloop/blob/main/benchmark.md) it cost about 1.6 to 1.9 times as much as a plain Claude Code session, and passed no more tasks. Use it for the enforced checks, not to save money.

## Quick start

In your project folder:

```bash
npx crewloop init
```

Restart Claude Code, then:

```
/crewloop Add rate limiting to the login endpoint
```

Needs Node 22.12+ and Claude Code 2.1.292 or later.

### Or as a Claude Code plugin

In Claude Code:

```
/plugin install crewloop --marketplace iamrishit8/crewloop
```

On Claude Code older than 2.1.275, run `/plugin marketplace add iamrishit8/crewloop`, then `/plugin install crewloop@crewloop`. Restart, then:

```
/crewloop:crewloop Add rate limiting to the login endpoint
```

Node is still needed. The loop and its checks are the same, generated from the same source. The differences:

| | `npx crewloop init` | Plugin |
|---|---|---|
| Set up | Per project, with questions | Once. The first run in a project creates `.crewloop/config.json` with the check commands it detects |
| Files in your project | Agents, skill, hooks, scripts, `CLAUDE.md` section | Only `.crewloop/`, plus `decisions.md` and `learning.md` once something is recorded |
| Model settings | All apply | Agents use the balanced models and the scout's is fixed; only `models.finalRetry` is read from your config. `profile` and `models.*` apply fully only to `init` |
| Shared through Git | Yes | Each person installs the plugin |
| Used automatically for changes | `CLAUDE.md` asks for it | Only the skill's description, or run it yourself |
| Autonomous mode | Yes | No: it needs `init` |

If a project has both, the project's hooks run and the plugin's do nothing, so nothing happens twice. `npx crewloop doctor` warns, and says how to turn the plugin off there.

## How it works

```
Request → pick a tier → write acceptance criteria
        → Workers → Gate → Tester → Evaluator → Done
              ↑________|______|_________|   failures only, up to 3 retries
```

| Tier | For | What runs |
|---|---|---|
| Trivial | Typo, copy change | Your session and the gate |
| Small | Contained bug fix | 1 worker, gate, tester |
| Solo | A change you could write yourself that still deserves a review | Your session, gate, evaluator |
| Full | Feature or risky change | Workers, gate, tester, evaluator |

The **gate** is your own commands, run by a script: type-check, lint and test, then any custom checks in the order they appear in `.crewloop/config.json`. Add one with `npx crewloop config commands.build "npm run build"`, and remove it with an empty value. All checks in one gate run share 9 minutes. Checks also run when a run starts; one that already fails doesn't fail the gate until it has passed once, so new breakage inside it isn't caught.

## What is enforced

Hooks and scripts, not just prompts:

- Small runs, and solo and full runs started with `--fix`, need proof: a changed test must fail on the code the run started from. Where that can't be shown, or you skip it, the run finishes and says why (see below).
- Testing can't start before the gate passes, and evaluation can't start before testing passes. In the solo tier, evaluation needs only the gate, and workers and testers are refused.
- The score is calculated by code. The default pass mark is 80, and any unmet criterion or critical issue fails.
- Changing code after a stage passed, or while the tester or evaluator runs, makes that stage run again (Git projects).
- With `Part` lines in the contract, every part needs a worker that reported done, and a blocked worker holds the build back.
- A run isn't complete until every stage for its tier has passed.
- After the retry limit, you take over.
- Only serious failures use a retry. Minor ones, as judged by the tester, are listed at the end as not fixed.
- A worker can't use the edit tools outside its part of the contract, the tester can edit only test files, and neither can edit `.crewloop/`.
- A file changed outside every part fails the gate, and a tester that changes anything but tests is sent back, however the edit was made (Git projects).

When agents report, hooks also hand your session the next step, so it doesn't have to ask. This has worked in real sessions when agents run in the background; the path for foreground agents is not yet verified. `status` remains the fallback.

It guards against skipped steps, not against a model that deliberately cancels a run. After three blocked stops with no progress, the run pauses so you are never stuck.

### File ownership

The contract lists each worker's files, as `Part 1: src/a.ts, src/api/`. A hook checks every edit a Crewloop agent makes with `Edit`, `Write` or `NotebookEdit`. Your own session, other agents and files outside the project are not affected. If the lines are missing or unreadable, workers aren't restricted, and the gate says so.

Shell commands get past that hook, so in Git projects the changes themselves are checked too:

- In small and full runs, a gate fails before running any check if a file changed since `start` is in no part. Earlier uncommitted work, files the checks write and the tester's tests are exempt.
- A tester whose run leaves any file other than a test changed is sent back.

It cannot catch:

- A worker editing another worker's part through the shell.
- A change reverted before the check.
- Changes to files Git ignores, or to files the checks have written.
- A worker starting on the wrong part: its part is whichever its first edit falls in.

### Proof of a fix

For small runs, and solo and full runs started with `--fix`, `finish` copies the starting commit to a temporary folder, runs your `test` command there, adds your changed tests and runs it again. The second run must fail. Your working tree and Git index are not touched.

Limits:

- A test that fails for an unrelated reason, such as importing a file that only the fix adds, counts as proof.
- Ignored `node_modules`, `.venv` and `vendor` folders are copied, which takes time and disk space for large ones. Editable installs, and scripts in a `.venv` that name it by absolute path, can still use the real project.
- It can't prove anything without Git or a test command, when the tests fail on the old code on their own, or when time runs out. The run then finishes and says why.
- `node .crewloop/runtime/cli.js prove --skip "<reason>"` turns it off for one run, and the reason is printed. The orchestrator can run this too.

## Keeping token use down

| Role | Balanced | Economy | Quality |
|---|---|---|---|
| Worker | Sonnet | Sonnet | Opus |
| Tester | Sonnet | Haiku | Sonnet |
| Evaluator | Opus | Sonnet | Opus |
| Last retry | Opus | Opus | Opus |

The orchestrator is your session's own model. Scripts run checks, count retries and add up scores. Agents exchange file paths and short reports.

Routing cost 43% less than running every agent on Opus. A plain session is still cheaper than either. See the [benchmark](https://github.com/iamrishit8/crewloop/blob/main/benchmark.md).

### Token budget

Off by default. `npx crewloop config tokenBudget 500000` pauses a run that has used more than that and asks you; `resume` allows one more budget, and `0` turns it off. It counts input, cache write and output tokens, not cache reads, of the chat and its agents since the run started.

It is checked between steps (before an agent starts, after its report and at the gate), so one agent can overshoot. It reads Claude Code's transcripts, whose format is internal: if they can't be read, there is no limit.

## Project memory

- `decisions.md`: choices that are costly to reverse.
- `learning.md`: lessons from fixes that passed. Repeats are merged, it holds 40, and each agent gets at most five that match its task.

## Autonomous mode

Crewloop can work through a list of tasks by itself, one fresh `claude -p` session per task, each running the normal loop.

```bash
npx crewloop auto plan "Add a settings page"   # writes .crewloop/auto/tasks.md for you to edit
npx crewloop auto run                          # shows the plan and asks before starting
```

It needs Git, a clean working tree and Crewloop installed. It works on a new branch, `crewloop/auto-<date>`, commits each task whose run finished, and never pushes. While it runs, `auto pause` ends the session after the current step, `auto stop` stops after the current task, `auto cancel` ends it now, and `auto resume` continues a paused or stopped list. `auto status` shows where it is.

**What it may do:** nobody is there to approve anything, so you grant it in advance. By default sessions run with `acceptEdits` and may read, search, edit and write files, start agents, use skills, run Crewloop's script and run your check commands. A session that can edit your test files and run your tests can run any code, so use it only where you would accept that. Your own Claude Code permission settings still apply.

Settings go under `auto` in `.crewloop/config.json`, and are read once when the runner starts:

| Setting | Default | Meaning |
|---|---|---|
| `maxTasks` | 10 | Tasks in one `run` or `resume` |
| `maxSessionsPerTask` | 3 | Sessions one task may use |
| `sessionMinutes` | 60 | Longest session |
| `contextLimit` | 0.35 | Share of the context window before the task moves to a new session |
| `usageLimit` | 80 | Percent of your 5-hour limit at which it waits for the reset, or of the weekly limit at which it stops |
| `permissionMode` | `acceptEdits` | Or `dontAsk` or `auto`; never `bypassPermissions` |
| `allowedTools` | `[]` | Extra permission rules |

A session that ends without finishing its task gets one retry, then the runner stops and leaves the changes uncommitted. A run that used up its retries or was cancelled stops the list at once. Claude Code is found as `claude` on your `PATH`; set `CLAUDE_BIN` otherwise.

Real unattended runs are not yet verified: it has only been tested against a stand-in for `claude`.

## Commands

| Command | Does |
|---|---|
| `npx crewloop init` | Set up or reconfigure |
| `npx crewloop init --yes` | Accept the defaults |
| `npx crewloop init --dry-run` | Show changes, write nothing |
| `npx crewloop init --force` | Replace files you edited, keeping a backup |
| `npx crewloop update` | Reapply your saved settings with the version you run. `--dry-run` previews; `--force` replaces edited files, keeping a backup |
| `npx crewloop doctor` | Report a broken or outdated setup, without changing anything |
| `npx crewloop config` | Change settings by answering the questions again |
| `npx crewloop config <key> <value>` | Set one value, such as `workers 2` or `models.worker.model opus` |
| `npx crewloop stats` | What each run caught, and tokens per run by agent and model. `--last 10`, `--all` or `--json` |
| `npx crewloop uninstall` | Remove what Crewloop added. It asks first; `--yes` skips, `--dry-run` previews, `--force` also removes edited files after a backup |
| `npx crewloop auto <command>` | Work through a task list unattended: `plan`, `run`, `pause`, `stop`, `resume`, `cancel`, `status` |
| `/crewloop <task>` | Run a task in Claude Code |

Upgrading from 0.1.0: run `npx crewloop@latest update` in your project.

## What gets installed

```
CLAUDE.md                    a short marked section; your content is kept
decisions.md, learning.md    created if missing
.claude/settings.json        hooks, merged with yours (indentation kept, one-line entries expanded)
.claude/agents/crewloop-*    worker, tester, evaluator, optional scout
.claude/skills/crewloop/     how to run a task
.crewloop/                   config and scripts
```

Your edited files are never overwritten without `--force`. If your linter or formatter checks `.crewloop/`, add it to the ignore list.

## Removing it

`npx crewloop uninstall` removes unchanged installed files, its hooks and its `CLAUDE.md` section. Your other settings, edited files and notes stay.

## Development

```bash
npm install
npm run check
```

After changing `src/templates.ts` or `src/runtime/`, run `npm run plugin` to rebuild the committed plugin.

See [architecture.md](https://github.com/iamrishit8/crewloop/blob/main/architecture.md) and [flow.md](https://github.com/iamrishit8/crewloop/blob/main/flow.md).

## License

MIT
