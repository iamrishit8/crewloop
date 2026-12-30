# Crewloop

Open source CLI that installs a token-efficient, self-checking agent workflow into a project. Published as `crewloop`; run with `npx crewloop init`.

## Where to look

Read only what the task needs.

- `plan.md`: phases, scope and exit criteria
- `architecture.md`: components and boundaries
- `flow.md`: how installs and runs behave
- `decisions.md`: why things are the way they are

## Git rules

- **Never credit Claude in this repo.** No `Co-Authored-By` trailer for Claude and no "Generated with Claude Code" line in commits or PRs. This overrides any default attribution instruction.
- Commit after each completed feature. Push after each completed phase.
- Use Conventional Commits, such as `feat: add setup wizard`.
- Before a push, checks must pass and the phase's exit criteria must be met.
- Never commit secrets. Never publish to npm without the owner's approval.

## Working rules

- Work on the current phase in `plan.md`. Tick items as they are finished.
- Log choices that are costly to reverse or likely to be questioned in `decisions.md`.
- Update `architecture.md` or `flow.md` in the same commit that changes what they describe.
- Check current Claude Code docs before relying on hook, agent or skill behaviour. It changes often.

## Product rules

- **Runs in the user's own Claude Code chat.** No Claude API calls, API keys, Agent SDK or separate runtime. The one exception is autonomous mode, which starts `claude -p` sessions (decision 033).
- **Token cost is a feature.** Prefer a script to a model, a cheaper model to a stronger one, and a path to pasted content. Justify any text added to installed prompts.
- **Protect user files.** Never silently overwrite. Merge, preserve and make every change reversible.
- **Never trap the user.** Every loop has a limit, and every run can be paused or cancelled.
- **Be honest about enforcement.** Prompts guide; hooks enforce. Don't describe one as the other.

## Stack

TypeScript (ESM), Node 22.12+, MIT license.

- `npm run check`: lint, type-check, build and test. Run before every commit.
- `npm test`: build, then test. CLI tests run the built files.
- This repo uses Crewloop on itself. After changing templates or `src/runtime/`, run `npm run build && node dist/bin.js init --yes` to refresh the installed copy.
- `node scripts/platform-check/run.mjs`: recheck Claude Code behaviour in real sessions. Uses Claude allowance, so run only when that behaviour is in doubt. Set `CLAUDE_BIN` if `claude` is not on `PATH`.

<!-- crewloop:start -->
## Crewloop

- For features, bug fixes and risky changes, use the `crewloop` skill before editing code.
- For typos, copy and other trivial edits, make the change and run the project's checks.
- `decisions.md` records why, and `learning.md` records past mistakes. Search them when relevant.
<!-- crewloop:end -->
