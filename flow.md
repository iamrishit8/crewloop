# Flow

Installing works as described. Running a task follows these steps by instruction; code enforces them from Phase 3.

## Installing

1. The user runs `npx crewloop init`.
2. Crewloop detects the stack and its test, lint and type-check commands.
3. The user chooses workers, optional agents, a model profile and limits, or accepts the defaults.
4. Crewloop shows the files it will create or change.
5. After confirmation, it writes them and records what it added.

Running `init` again uses the saved config as its defaults. Files you edited are kept unless you pass `--force`, which backs them up first. Turning off an optional agent removes its file if you haven't edited it.

## Running a task

```mermaid
flowchart TD
    A[User request] --> B[Orchestrator chooses tier]
    B -->|Trivial| T[Edit in main session]
    T --> TG{Gate passes?}
    TG -->|No| T
    TG -->|Yes| Z[Done]
    B -->|Small or Full| C[Write contract]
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

The retry limit also applies to the Trivial tier.

## The contract

A short file written before any code. It contains the goal, testable acceptance criteria, file ownership for each worker, and relevant lessons. Every agent works from it.

## Retrying

1. Only failed items go back to the worker.
2. The first two retries resume the same worker where possible.
3. The third and final retry uses a fresh worker on a stronger model.
4. If that fails, the user gets a summary of what was tried and what still fails.

Every report is checked, including a resent one. The session may pause while an agent is still running; stages are enforced once nothing is running.

After any fix the gate runs again. The tester and evaluator recheck the failed items and anything the fix touched.

## Remembering

- A choice that affects future work goes in `decisions.md`.
- A mistake that could happen again goes in `learning.md`, merged with similar lessons.
- The next contract includes only the lessons relevant to that task.
