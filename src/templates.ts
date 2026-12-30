/**
 * Everything Crewloop installs. This text is loaded into users' sessions and costs
 * them tokens on every run, so add to it only when it changes behaviour.
 */
import { readFileSync } from 'node:fs';
import { IGNORED, type Config, type ModelChoice, type Role } from './config.js';

export type Kind =
  /** Written and updated by Crewloop, unless the user has edited it. */
  | 'owned'
  /** A marked block inside a file the user owns. */
  | 'block'
  /** Created once, then left to the project. */
  | 'seed'
  /** Holds the wizard's answers, so it is rewritten to match them. */
  | 'config'
  /** Hooks merged into a settings file the user owns. */
  | 'hooks';

export interface Artifact {
  path: string;
  kind: Kind;
  content: string;
}

export function artifacts(config: Config): Artifact[] {
  const owned = (path: string, content: string): Artifact => ({ path, content, kind: 'owned' });

  return [
    { path: '.crewloop/config.json', kind: 'config', content: JSON.stringify(config, null, 2) + '\n' },
    owned('.crewloop/.gitignore', IGNORED),
    // The user's linter shouldn't check our files.
    ...runtime().map(({ name, content }) => owned(`.crewloop/runtime/${name}`, name.endsWith('.js') ? '/* eslint-disable */\n' + content : content)),
    { path: '.claude/settings.json', kind: 'hooks', content: JSON.stringify(hooks('${CLAUDE_PROJECT_DIR}/.crewloop/runtime/hook.js')) },
    ...agents(config.models, config.scout).map(({ name, content }) => owned(`.claude/agents/${name}.md`, content)),
    owned('.claude/skills/crewloop/SKILL.md', skill(false)),
    { path: 'CLAUDE.md', kind: 'block', content: CLAUDE_BLOCK },
    { path: 'decisions.md', kind: 'seed', content: DECISIONS },
    { path: 'learning.md', kind: 'seed', content: LEARNING },
  ];
}

export function agents(models: Record<Role, ModelChoice>, withScout: boolean): { name: string; content: string }[] {
  const files = [
    { name: 'crewloop-worker', content: worker(models.worker) },
    { name: 'crewloop-tester', content: tester(models.tester) },
    { name: 'crewloop-evaluator', content: evaluator(models.evaluator) },
  ];
  if (withScout) files.push({ name: 'crewloop-scout', content: scout(models.scout) });
  return files;
}

/** The compiled scripts in src/runtime, copied so they run without this package. */
export function runtime(): { name: string; content: string }[] {
  // Resolves to dist/runtime whether this module runs from src/ or dist/.
  const folder = new URL('../dist/runtime/', import.meta.url);
  const names = ['state.js', 'rules.js', 'checks.js', 'memory.js', 'proof.js', 'ownership.js', 'tokens.js', 'config.js', 'detect.js', 'host.js', 'cli.js', 'hook.js'];
  const files = names.map((name) => ({ name, content: readFileSync(new URL(name, folder), 'utf8') }));
  // Keeps Node reading these as ES modules inside a CommonJS project.
  return [{ name: 'package.json', content: '{ "type": "module" }\n' }, ...files];
}

/** Matchers are unanchored patterns, so they also match a plugin's `crewloop:crewloop-worker`. */
export function hooks(script: string) {
  const hook = { type: 'command', command: 'node', args: [script], timeout: 30 };
  return {
    PreToolUse: [{ matcher: 'Agent|SubagentHandback|Edit|Write|NotebookEdit', hooks: [hook] }],
    SubagentStart: [{ matcher: 'crewloop-(worker|tester|evaluator)', hooks: [hook] }],
    SubagentStop: [{ matcher: 'crewloop-.*', hooks: [hook] }],
    Stop: [{ hooks: [hook] }],
    UserPromptSubmit: [{ hooks: [hook] }],
    PostToolUse: [{ matcher: 'Agent', hooks: [hook] }],
  };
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
LESSON: [area] <what would prevent the failure you fixed, or none>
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
{"verdict": "pass", "tests_added": [], "failures": [{"where": "file:line", "problem": "", "repro": "", "severity": "serious|minor"}]}
\`\`\`

serious: breaks a criterion, wrong results, data loss, a crash or a security hole. minor: everything else; never leave a failing test for one.
Use "fail" only if a failure is serious, otherwise "pass".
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

export function skill(plugin: boolean): string {
  const cli = plugin ? 'node "${CLAUDE_PLUGIN_ROOT}/runtime/cli.js"' : 'node .crewloop/runtime/cli.js';
  const agent = (role: string) => `${plugin ? 'crewloop:' : ''}crewloop-${role}`;
  // A plugin user has no config until `start` writes one.
  const first = plugin
    ? 'From the project folder, run `start <tier> <short-name>`, which creates `.crewloop/config.json` if missing. Then read it for `workers`.'
    : 'Read `.crewloop/config.json` for `workers`, then run `start <tier> <short-name>`.';
  const askScout = plugin
    ? `and the config has \`scout: true\`, ask \`${agent('scout')}\` first`
    : `and \`${agent('scout')}\` exists, ask it first`;
  return `---
name: crewloop
description: Build, test and score a code change with a small agent crew. Use for features, bug fixes and risky changes.
---
# Crewloop

You are the orchestrator. The task is the user's request. $ARGUMENTS

A script tracks the run, checks every report and computes the score. Run it as \`${cli} <command>\` and do what it prints, giving \`start\`, \`gate\` and \`finish\` a 10 minute timeout. Hooks block steps taken out of order. Never edit anything under \`.crewloop/\` except your contract.

## 1. Start

${first}

| Tier | For |
|---|---|
| trivial | Typo, copy change: make it yourself, then \`finish\` |
| small | Contained bug fix |
| solo | A change you could write yourself that still deserves an independent review. No workers or tester |
| full | New feature or risky change. Always for authentication, payments, data migrations and security |

A bug fix needs a test that fails without it, which \`finish\` checks; in the solo and full tiers add \`--fix\` to \`start\`. If no test can show it, run \`prove --skip "<reason>"\`.

## 2. Contract

Write \`contract.md\` in the run folder:
- Goal
- Acceptance criteria: numbered and testable
- Parts: one per worker, each owning different files, as \`Part 1: src/a.ts, src/api/\` (files, or folders ending in \`/\`)
- Project rules that matter here

Don't read \`learning.md\`: agents receive the lessons that apply.

\`workers\` is a maximum. Split only independent work. If you don't know where the code is ${askScout}.

## 3. Loop

- Solo: make the change yourself, run \`gate\`, then give \`${agent('evaluator')}\` the paths of \`contract.md\` and \`changes.diff\`. No other agents.

Small and full:

- Start one \`${agent('worker')}\` per part, together if several. Pass the contract path and part number, not the contents. Wait for all.
- Run \`gate\`. It runs the checks and writes \`changes.diff\`.
- Give \`${agent('tester')}\`, then in the full tier \`${agent('evaluator')}\`, the paths of \`contract.md\` and \`changes.diff\`.

All tiers:

- The next step arrives after your agents report, with any failures to send back. Run \`status\` only if it didn't.
- Last, check each criterion against the diff yourself and run \`finish\`. Only \`finish\` completes a run.

To ask the user something, run \`pause\` first, then \`resume\`. If they say to stop, run \`cancel\`. Don't commit unless asked, and never stage, stash or reset.

## Record

- For a choice that is costly to reverse, run \`decision "<title>" "<why>"\`.
- \`finish\` records lessons from fixes. To add one yourself, run \`lesson <area> "<one sentence>"\`.

## Report

Tell the user the tier, what changed, check results, score, retries used and any minor issues \`finish\` lists.
`;
}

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

One line each, as \`- [area] lesson\`. Crewloop merges repeats, keeps 40 and gives agents the ones that match their task.
`;
