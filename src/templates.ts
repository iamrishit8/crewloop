/**
 * Everything Crewloop installs. This text is loaded into users' sessions and costs
 * them tokens on every run, so add to it only when it changes behaviour.
 */
import type { Config, ModelChoice } from './config.js';

export type Kind =
  /** Written and updated by Crewloop, unless the user has edited it. */
  | 'owned'
  /** A marked block inside a file the user owns. */
  | 'block'
  /** Created once, then left to the project. */
  | 'seed'
  /** Holds the wizard's answers, so it is rewritten to match them. */
  | 'config';

export interface Artifact {
  path: string;
  kind: Kind;
  content: string;
}

export function artifacts(config: Config): Artifact[] {
  const owned = (path: string, content: string): Artifact => ({ path, content, kind: 'owned' });
  const agents = [
    owned('.claude/agents/crewloop-worker.md', worker(config.models.worker)),
    owned('.claude/agents/crewloop-tester.md', tester(config.models.tester)),
    owned('.claude/agents/crewloop-evaluator.md', evaluator(config.models.evaluator)),
  ];
  if (config.scout) agents.push(owned('.claude/agents/crewloop-scout.md', scout(config.models.scout)));

  return [
    { path: '.crewloop/config.json', kind: 'config', content: JSON.stringify(config, null, 2) + '\n' },
    owned('.crewloop/.gitignore', 'runs/\nbackups/\n'),
    ...agents,
    owned('.claude/skills/crewloop/SKILL.md', SKILL),
    { path: 'CLAUDE.md', kind: 'block', content: CLAUDE_BLOCK },
    { path: 'decisions.md', kind: 'seed', content: DECISIONS },
    { path: 'learning.md', kind: 'seed', content: LEARNING },
  ];
}

interface Agent {
  name: string;
  description: string;
  tools: string;
  maxTurns: number;
  omitClaudeMd?: boolean;
  body: string;
}

function agent(choice: ModelChoice, spec: Agent): string {
  const header = [
    '---',
    `name: ${spec.name}`,
    `description: ${spec.description} Used only by the crewloop skill.`,
    `tools: ${spec.tools}`,
    `model: ${choice.model}`,
    `effort: ${choice.effort}`,
    `maxTurns: ${spec.maxTurns}`,
    ...(spec.omitClaudeMd ? ['omitClaudeMd: true'] : []),
    '---',
  ];
  return `${header.join('\n')}\n${spec.body}`;
}

const worker = (choice: ModelChoice) =>
  agent(choice, {
    name: 'crewloop-worker',
    description: 'Implements one part of a Crewloop contract.',
    tools: 'Read, Grep, Glob, Edit, Write, Bash',
    maxTurns: 40,
    body: `Read the contract at the path you were given. Do only your part.

- Edit only the files your part owns. If you need another file, report blocked.
- Follow the project's existing conventions.
- Run the checks relevant to your change. Do not commit, stage, stash or reset.

Reply with only:

STATUS: done | blocked
FILES: <changed paths, comma separated>
NOTES: <at most 3 lines>
LESSON: <one reusable lesson, or none>
`,
  });

const tester = (choice: ModelChoice) =>
  agent(choice, {
    name: 'crewloop-tester',
    description: 'Tests a finished change and reports failures.',
    tools: 'Read, Grep, Glob, Edit, Write, Bash',
    maxTurns: 25,
    omitClaudeMd: true,
    body: `Read the contract and the diff at the paths you were given. Try to break the change: check each acceptance criterion and its edge cases.

- You may add or extend tests. Never change source code to make a test pass.
- Report only real failures you reproduced or can point to in the code. Do not commit, stage, stash or reset.

Reply with only this JSON block:

\`\`\`json
{"verdict": "pass", "tests_added": [], "failures": [{"where": "file:line", "problem": "", "repro": ""}]}
\`\`\`

Use "fail" if failures is not empty. Otherwise use "pass" with an empty list.
`,
  });

const evaluator = (choice: ModelChoice) =>
  agent(choice, {
    name: 'crewloop-evaluator',
    description: 'Scores a tested change against its contract.',
    tools: 'Read, Grep, Glob',
    maxTurns: 12,
    omitClaudeMd: true,
    body: `Judge the change described by the contract and diff at the paths you were given. Read surrounding code only as needed. You cannot edit files.

Rate each area from 0 to 100, on evidence in the code:
- criteria: the acceptance criteria are met
- correctness: behaviour and edge cases are right
- quality: it is simple and fits the codebase and the contract's project rules
- security: it introduces no weakness

Reply with only this JSON block:

\`\`\`json
{"criteria": 0, "correctness": 0, "quality": 0, "security": 0, "unmet": [], "critical": [], "fixes": []}
\`\`\`

unmet: numbers of criteria not satisfied. critical: serious bugs or security holes, with file:line. fixes: the most valuable changes, at most 5, one line each.
`,
  });

const scout = (choice: ModelChoice) =>
  agent(choice, {
    name: 'crewloop-scout',
    description: 'Finds the files relevant to a task.',
    tools: 'Read, Grep, Glob',
    maxTurns: 10,
    omitClaudeMd: true,
    body: `Find the files relevant to the task you were given. Reply with at most 10 lines of "path: why it matters". Do not include file contents.
`,
  });

const SKILL = `---
name: crewloop
description: Build, test and score a code change with a small agent crew. Use for features, bug fixes and risky changes.
---
# Crewloop

You are the orchestrator. The task is the user's request. $ARGUMENTS

Read \`.crewloop/config.json\` once for \`workers\`, \`passScore\`, \`maxRetries\`, \`commands\` and \`models\`.

## 1. Choose a tier

State it in one line.

| Tier | For | Steps |
|---|---|---|
| Trivial | Typo, copy change | Make the change yourself, then Gate |
| Small | Contained bug fix | Contract, one worker, Gate, Test |
| Full | New feature, risky change | All steps |

Authentication, payments, data migrations and security are always Full.

## 2. Contract

Create \`.crewloop/runs/<date>-<short-name>/contract.md\` with:
- Goal
- Acceptance criteria: numbered and testable
- Parts: one per worker, each with the files it owns, with no overlap
- Project rules that matter here
- Lessons: only the lines of \`learning.md\` that apply

\`workers\` is a maximum. Split the work only when the parts are independent. If you don't know where the code is and \`crewloop-scout\` exists, ask it first.

## 3. Build

Start one \`crewloop-worker\` per part, together if there are several. Give each the contract path and its part number, not the contents. Wait for all of them.

## 4. Gate

Run each non-empty command in \`commands\`. On failure, retry with only the failing lines (about 40 at most).

## 5. Test

Write \`changes.diff\` in the run folder with \`git diff HEAD\`, then append the paths from \`git ls-files --others --exclude-standard\`; agents read new files directly. Without Git, list the changed files. Never stage, unstage, stash or reset: the index belongs to the user.

Give \`crewloop-tester\` the contract and diff paths. If it added tests, run the Gate again.

## 6. Evaluate

Refresh \`changes.diff\`, then give \`crewloop-evaluator\` the contract and diff paths.
Score = 0.40 criteria + 0.25 correctness + 0.20 quality + 0.15 security.
It passes only if the score is at least \`passScore\` and both \`unmet\` and \`critical\` are empty.

## 7. Final check

Check each acceptance criterion against the diff yourself and run the Gate once more.

## Retries

Any failure above is one retry, up to \`maxRetries\`.
- Send back only the failed items.
- Before the last retry, resume the same worker with SendMessage and wait for its reply.
- For the last retry, start a new \`crewloop-worker\` and pass the \`model\` and \`effort\` from \`models.finalRetry\`.
- After a fix, run the Gate again, then recheck the failed items and the code the fix touched.
- With no retries left, stop and tell the user what was tried and what still fails.

## Record

- Append choices that are costly to reverse to \`decisions.md\`.
- If a failure taught something reusable, add one line to \`learning.md\` as \`- [area] lesson\`. Merge similar lines and keep it under 40.

## Finish

Report the tier, what changed, check results, score and retries used. Commit only if the user asked. If the user says to stop, stop.
`;

const CLAUDE_BLOCK = `<!-- crewloop:start -->
## Crewloop

- For features, bug fixes and risky changes, use the \`crewloop\` skill before editing code.
- For typos, copy and other trivial edits, make the change and run the project's checks.
- \`decisions.md\` records why, and \`learning.md\` records past mistakes. Search them when relevant.
<!-- crewloop:end -->`;

const DECISIONS = `# Decisions

Choices that are costly to reverse, and why. Add new entries at the end.
`;

const LEARNING = `# Lessons

One line each, as \`- [area] lesson\`. Merge similar lines and keep under 40.
`;
