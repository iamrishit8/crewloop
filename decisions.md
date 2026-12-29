# Decisions

Newest last. Don't rewrite old entries; add a new one that replaces them.

## 001: Name the project `crewloop`
2026-12-29. A crew of agents loops until the work passes. The npm name had no existing package when checked. It is not reserved until we publish.

## 002: Support only Claude Code in v1
2026-12-29. Enforcement depends on its hooks and subagents. Platform-specific code stays in one adapter so other tools can follow.

## 003: Run inside the user's session
2026-12-29. The main session is the orchestrator, so it can talk to the user and needs no API key. A separate runtime would give more control, but is a much larger product.

## 004: Enforce with hooks, guide with prompts
2026-12-29. Models can skip written instructions. Hooks can block a run from finishing early. They cannot guarantee that every task starts a run.

## 005: Match the crew to the task
2026-12-29. Every subagent loads its own context, so running all of them for small changes wastes tokens. We use three tiers and treat the worker count as a maximum.

## 006: Route models by role and escalate on failure
2026-12-29. Sonnet builds and tests, Opus evaluates, and workers move to Opus only for the final retry. These are starting assumptions for Phase 5 to test.

## 007: Let code do the mechanical work
2026-12-29. Scripts run checks, total scores and count retries. This costs no model tokens and gives consistent results.

## 008: Pass at 80/100 with 3 retries
2026-12-29. Both are configurable. Critical bugs and unmet criteria fail a run regardless of score.

## 009: Do not credit Claude in commits or PRs
2026-12-29. Owner's rule. Set in `CLAUDE.md` and `.claude/settings.json`.

## 010: Generate the Graphify graph at the end
2026-12-29. It documents how this repo was built. It is not a dependency or a feature for Crewloop users.
