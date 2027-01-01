# Benchmark

**Crewloop has not yet passed a task that a plain Claude Code session failed.** In the harder benchmark every setup passed everything, and the solo tier cost 1.65 times as much as a plain session, the full crew 1.83 times.

## Harder tasks: plain, solo and full

Measured 1 January 2027, macOS, headless sessions, every main session on Opus. Raw results: [`scripts/benchmark/results-hard-2027-01-01.jsonl`](scripts/benchmark/results-hard-2027-01-01.jsonl). Tasks: [`tasks-hard.mjs`](scripts/benchmark/tasks-hard.mjs).

Averages over the 8 task runs that all three setups completed:

| Setup | Accepted | Cost per task | Tokens per task | Time |
|---|---|---|---|---|
| Plain session | 8/8 | $0.23 | 113,000 | 43 s |
| Solo tier | 8/8 | $0.38 | 225,000 | 78 s |
| Full crew | 8/8 | $0.42 | 329,000 | 105 s |

- Five tasks, each spanning several files: a change of money units, reversible deletion, a cache with invalidation, month-end billing dates and a permissions hole.
- Two rounds were planned. It stopped at 80% of the five-hour usage limit after 26 of 30 sessions. Plain and solo also passed the one further run they each had.
- No Crewloop run needed a retry, and the evaluator scored all of them from 95.6 to 98.9.
- The machine was heavily loaded, so treat the times as rough.

### What this means

- **No quality gain was measured.** These tasks are still too easy for a plain Opus session, so they can't show whether the extra stages catch anything. They don't show that they don't.
- **The solo tier used about a third fewer tokens than the full crew,** but was only about 10% cheaper, as much of the crew's tokens are cache reads and cheaper models.
- **No defaults changed.** With every setup passing, there is nothing to tune against.

## First benchmark: small tasks

Measured on small tasks, Crewloop cost 1.85 times as much as a plain session and passed no more of them.

Measured 30 December 2026 on Claude Code 2.1.358, macOS, headless sessions. Raw results: [`scripts/benchmark/results-2026-12-30.jsonl`](scripts/benchmark/results-2026-12-30.jsonl).

### Results

| Setup | Accepted | Cost per accepted task | Tokens per accepted task | Average time |
|---|---|---|---|---|
| Plain session | 10/10 | $0.14 | 81,000 | 21 s |
| Crewloop, every agent on Opus | 10/10 | $0.47 | 322,000 | 56 s |
| Crewloop, routed (default) | 10/10 | $0.27 | 206,000 | 55 s |

Cost per accepted task, by tier:

| Tier | Tasks | Plain | All Opus | Routed |
|---|---|---|---|---|
| Trivial | 2 | $0.09 | $0.13 | $0.11 |
| Small | 4 | $0.14 | $0.41 | $0.26 |
| Full | 4 | $0.18 | $0.69 | $0.35 |

Cost is the API price Claude Code reports. On a subscription it counts against your usage limits instead. Tokens include cache reads, which are much cheaper than other tokens.

### Method

- Ten tasks, each a tiny JavaScript project. All three setups used Opus for the main session.
- A task is accepted if a hidden check passes. The model never sees it, and Crewloop's own score is not used.
- The routed setup is the Balanced profile.

### What this does not show

- **Quality.** A plain session passed every task, so there was nothing for the extra stages to catch. Harder tasks and larger codebases are untested.
- **Variance.** Each task ran once per setup.
- **Interactive use**, where a long session has more context than these fresh ones.

### Where the tokens go

In routed runs the main session used about 57% of all tokens, the workers 23%, the tester 15% and the evaluator 5%. Cheaper agent models cannot reduce the first share, so fewer orchestration turns is the next thing to try.

## Run it

```bash
npm run build
node scripts/benchmark/run.mjs                           # small tasks
node scripts/benchmark/run.mjs --set hard --repeats 2    # harder tasks
```

The small set runs 30 real sessions, about $9 at API prices. The hard set runs 15 a round, about $5 a round, and stops itself near your usage limits. **This can use up a subscription's 5-hour limit.** If it stops, run it again to finish the missing sessions. Use `--tasks` and `--modes` to run less.
