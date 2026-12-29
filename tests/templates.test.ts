import { expect, test } from 'vitest';
import { defaultConfig } from '../src/config.js';
import { artifacts } from '../src/templates.js';

const config = defaultConfig({ test: '', lint: '', typecheck: '' });
const content = (path: string, value = config) =>
  artifacts(value).find((a) => a.path === path)?.content ?? '';

test('writes each agent with its configured model', () => {
  expect(content('.claude/agents/crewloop-worker.md')).toContain('model: sonnet\neffort: medium');
  expect(content('.claude/agents/crewloop-evaluator.md')).toContain('model: opus\neffort: medium');
});

test('the evaluator cannot edit, and only the worker loads CLAUDE.md', () => {
  expect(content('.claude/agents/crewloop-evaluator.md')).toContain('tools: Read, Grep, Glob\n');
  expect(content('.claude/agents/crewloop-tester.md')).toContain('omitClaudeMd: true');
  expect(content('.claude/agents/crewloop-worker.md')).not.toContain('omitClaudeMd');
});

test('installs the scout only when asked', () => {
  const scout = '.claude/agents/crewloop-scout.md';
  expect(content(scout)).toBe('');
  expect(content(scout, { ...config, scout: true })).toContain('model: haiku');
});

// A real run once used `git add -N` and `git reset`, which unstages the user's work.
test('tells the orchestrator to leave the Git index alone', () => {
  expect(content('.claude/skills/crewloop/SKILL.md')).toContain('Never stage, unstage, stash or reset');
});

// Guards the token budget: these are loaded into users' sessions.
test('keeps installed prompts small', () => {
  const all = artifacts({ ...config, scout: true });
  const size = (match: string) =>
    all.filter((a) => a.path.includes(match)).reduce((sum, a) => sum + a.content.length, 0);
  expect(size('CLAUDE.md')).toBeLessThan(500);
  expect(size('SKILL.md')).toBeLessThan(3500);
  expect(size('.claude/agents/')).toBeLessThan(4000);
});
