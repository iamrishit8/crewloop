# Graph Report - crewloop  (2026-12-30)

## Corpus Check
- 43 files · ~24,402 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 387 nodes · 866 edges · 16 communities
- Extraction: 99% EXTRACTED · 1% INFERRED · 0% AMBIGUOUS · INFERRED: 7 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- runtime/cli.ts
- ref_node_fs
- config.ts
- writer.ts
- Decisions
- stats.ts
- benchmark/run.mjs
- Crewloop: build plan
- templates.ts
- detect.ts
- <img src="https://iamrishit8.github.io/crewloop/logo.svg" width="32" alt=""> crewloop
- Flow
- setup
- Benchmark
- Architecture
- Contributing

## God Nodes (most connected - your core abstractions)
1. `artifacts()` - 17 edges
2. `readInside()` - 17 edges
3. `parseConfig()` - 16 edges
4. `init()` - 15 edges
5. `uninstall()` - 13 edges
6. `fingerprint()` - 12 edges
7. `planChanges()` - 12 edges
8. `defaultConfig()` - 11 edges
9. `allRuns()` - 11 edges
10. `project()` - 11 edges

## Surprising Connections (you probably didn't know these)
- `open()` --indirect_call--> `session()`  [INFERRED]
  src/runtime/cli.ts → scripts/benchmark/run.mjs
- `start()` --indirect_call--> `session()`  [INFERRED]
  src/runtime/cli.ts → scripts/benchmark/run.mjs
- `parse()` --calls--> `parseConfig()`  [EXTRACTED]
  tests/config.test.ts → src/config.ts
- `setup()` --calls--> `save()`  [EXTRACTED]
  tests/stats.test.ts → src/runtime/state.ts
- `content()` --calls--> `artifacts()`  [EXTRACTED]
  tests/templates.test.ts → src/templates.ts

## Import Cycles
- None detected.

## Communities (16 total, 0 thin omitted)

### Community 0 - "runtime/cli.ts"
Cohesion: 0.09
Nodes (53): changed(), CODE_ONLY, fingerprint(), git(), runGate(), untracked(), writeDiff(), [command, ...args] (+45 more)

### Community 1 - "ref_node_fs"
Cohesion: 0.06
Nodes (32): input, env, hook, lines(), report(), settings, addLesson(), COMMON (+24 more)

### Community 2 - "config.ts"
Cohesion: 0.11
Nodes (38): createProgram(), asObject(), Config, ConfigError, defaultConfig(), Effort, EFFORTS, fail() (+30 more)

### Community 3 - "writer.ts"
Cohesion: 0.13
Nodes (34): diagnose(), doctor(), Findings, LINTERS, unignored(), installed(), isInstalled(), prune() (+26 more)

### Community 4 - "Decisions"
Cohesion: 0.06
Nodes (32): 001: Name the project `crewloop`, 002: Support only Claude Code in v1, 003: Run inside the user's session, 004: Enforce with hooks, guide with prompts, 005: Match the crew to the task, 006: Route models by role and escalate on failure, 007: Let code do the mechanical work, 008: Pass at 80/100 with 3 retries (+24 more)

### Community 5 - "stats.ts"
Cohesion: 0.15
Nodes (19): add(), Call, collect(), format(), cells(), table(), group(), HEADINGS (+11 more)

### Community 6 - "benchmark/run.mjs"
Cohesion: 0.10
Nodes (13): accepted(), chosen, cli, crewRun(), done, env, MODES, out (+5 more)

### Community 7 - "Crewloop: build plan"
Cohesion: 0.11
Nodes (17): After v1, Crewloop: build plan, Default workflow, Main risks, Model routing (Balanced profile), Phase 0: Foundation, Phase 1: CLI skeleton and platform checks, Phase 2: Setup wizard and templates (+9 more)

### Community 8 - "templates.ts"
Cohesion: 0.22
Nodes (13): Agent, agent(), artifacts(), evaluator(), HOOK, HOOKS, Kind, runtime() (+5 more)

### Community 9 - "detect.ts"
Cohesion: 0.24
Nodes (9): Commands, detect(), Detection, go(), node(), packageManager(), python(), read() (+1 more)

### Community 10 - "<img src="https://iamrishit8.github.io/crewloop/logo.svg" width="32" alt=""> crewloop"
Cohesion: 0.17
Nodes (11): Commands, Development, How it works, <img src="https://iamrishit8.github.io/crewloop/logo.svg" width="32" alt=""> crewloop, Keeping token use down, License, Project memory, Quick start (+3 more)

### Community 11 - "Flow"
Cohesion: 0.20
Nodes (9): Changing and removing, Flow, Installing, Measuring, Remembering, Retrying, Running a task, The contract (+1 more)

### Community 12 - "setup"
Cohesion: 0.39
Nodes (8): setup(), agent(), cli(), hook(), launch(), run(), stop(), work()

### Community 13 - "Benchmark"
Cohesion: 0.29
Nodes (6): Benchmark, Method, Results, Run it, What this does not show, Where the tokens go

### Community 14 - "Architecture"
Cohesion: 0.33
Nodes (5): Architecture, Boundaries, Installed workflow, Installer, Overview

### Community 15 - "Contributing"
Cohesion: 0.33
Nodes (5): Checks that use your Claude allowance, Contributing, Rules, Setup, Where things are

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `setup()` connect `setup` to `ref_node_fs`?**
  _High betweenness centrality (0.031) - this node is a cross-community bridge._
- **Should `runtime/cli.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.09453551912568306 - nodes in this community are weakly interconnected._
- **Why does `project()` connect `ref_node_fs` to `stats.ts`, `detect.ts`, `setup`?**
  _High betweenness centrality (0.018) - this node is a cross-community bridge._
- **Should `ref_node_fs` be split into smaller, more focused modules?**
  _Cohesion score 0.06428988895382817 - nodes in this community are weakly interconnected._
- **Why does `artifacts()` connect `templates.ts` to `config.ts`, `writer.ts`?**
  _High betweenness centrality (0.011) - this node is a cross-community bridge._
- **Should `config.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.10823529411764705 - nodes in this community are weakly interconnected._
- **Should `writer.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.13086770981507823 - nodes in this community are weakly interconnected._