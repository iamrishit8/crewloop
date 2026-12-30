# Contributing

## Setup

You need Node 22.12+ and Git.

```bash
npm install
npm run check
```

`check` runs lint, type-check, build and tests. It must pass before a pull request. No Claude account is needed for it.

## Where things are

- `src/`: the installer and its commands
- `src/runtime/`: scripts copied into users' projects. They may import only Node built-ins and each other.
- `src/templates.ts`: every prompt Crewloop installs
- `architecture.md`, `flow.md`, `decisions.md`: how it fits together, and why

## Rules

- **Token cost matters.** Installed text is paid for on every run. Say why an addition changes behaviour.
- **Protect user files.** Never overwrite silently, and keep every change reversible.
- **Never trap the user.** Loops have limits, and runs can be paused or cancelled.
- Use Conventional Commits, such as `fix: keep edited agents on update`.
- Update `architecture.md` or `flow.md` in the commit that changes what they describe.

## Checks that use your Claude allowance

These start real sessions, so CI doesn't run them. Set `CLAUDE_BIN` if `claude` is not on your `PATH`.

- `node scripts/platform-check/run.mjs`: the Claude Code behaviour Crewloop depends on.
- `npm run build && node scripts/benchmark/run.mjs`: cost and pass rate against a plain session. The full set is 30 sessions and can use up a 5-hour limit; narrow it with `--tasks` and `--modes`. Results are in `benchmark.md`.
