# Benchmark

**On small tasks, Crewloop cost 1.85 times as much as a plain Claude Code session, and passed no more of them.** Its model routing cost 43% less than running every agent on Opus, with the same pass rate.

Measured 30 December 2026 on Claude Code 2.1.358, macOS, headless sessions. Raw results: [`scripts/benchmark/results-2026-12-30.jsonl`](scripts/benchmark/results-2026-12-30.jsonl).

## Results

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

## Method

- Ten tasks, each a tiny JavaScript project. All three setups used Opus for the main session.
- A task is accepted if a hidden check passes. The model never sees it, and Crewloop's own score is not used.
- The routed setup is the Balanced profile.

## What this does not show

- **Quality.** A plain session passed every task, so there was nothing for the extra stages to catch. Harder tasks and larger codebases are untested.
- **Variance.** Each task ran once per setup.
- **Interactive use**, where a long session has more context than these fresh ones.

## Where the tokens go

In routed runs the main session used about 57% of all tokens, the workers 23%, the tester 15% and the evaluator 5%. Cheaper agent models cannot reduce the first share, so fewer orchestration turns is the next thing to try.

## Run it

```bash
npm run build
node scripts/benchmark/run.mjs
```

It runs 30 real sessions, about $9 at API prices. **This can use up a subscription's 5-hour limit.** If it stops, run it again to finish the missing sessions. Use `--tasks` and `--modes` to run less.
