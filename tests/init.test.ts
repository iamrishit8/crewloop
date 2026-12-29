import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { project } from './helpers.js';

const bin = resolve('dist/bin.js');
const init = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [bin, 'init', ...args], { cwd, encoding: 'utf8' });
const read = (root: string, path: string) => readFileSync(resolve(root, path), 'utf8');
const config = (root: string) => JSON.parse(read(root, '.crewloop/config.json'));

test('installs into an empty project', () => {
  const root = project();
  expect(init(root, '--yes').status).toBe(0);
  expect(readdirSync(resolve(root, '.claude/agents')).sort()).toEqual([
    'crewloop-evaluator.md',
    'crewloop-tester.md',
    'crewloop-worker.md',
  ]);
  for (const file of ['.claude/skills/crewloop/SKILL.md', 'CLAUDE.md', 'decisions.md', 'learning.md']) {
    expect(existsSync(resolve(root, file)), file).toBe(true);
  }
});

test('preserves an existing project and changes nothing the second time', () => {
  const root = project({
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    'CLAUDE.md': '# House rules\n',
    'decisions.md': 'ours\n',
    '.claude/agents/mine.md': 'mine\n',
  });
  init(root, '--yes');
  expect(read(root, 'CLAUDE.md')).toMatch(/^# House rules\n\n<!-- crewloop:start -->/);
  expect(read(root, 'decisions.md')).toBe('ours\n');
  expect(read(root, '.claude/agents/mine.md')).toBe('mine\n');
  expect(config(root).commands.test).toBe('npm run test');

  const manifest = read(root, '.crewloop/manifest.json');
  const second = init(root, '--yes');
  expect(second.stdout).toContain('Already up to date');
  expect(read(root, '.crewloop/manifest.json')).toBe(manifest);
});

test('applies an edited config and keeps it', () => {
  const root = project();
  init(root, '--yes');
  const edited = { ...config(root), scout: true, workers: 2 };
  writeFileSync(resolve(root, '.crewloop/config.json'), JSON.stringify(edited));

  expect(init(root, '--yes').status).toBe(0);
  expect(config(root).workers).toBe(2);
  expect(existsSync(resolve(root, '.claude/agents/crewloop-scout.md'))).toBe(true);
});

test('writes nothing on a dry run, a broken config or a missing terminal', () => {
  const root = project();
  expect(init(root, '--yes', '--dry-run').status).toBe(0);
  expect(readdirSync(root)).toEqual([]);

  const asked = init(root);
  expect(asked.status).toBe(1);
  expect(asked.stderr).toContain('--yes');
  expect(readdirSync(root)).toEqual([]);

  const broken = project({ '.crewloop/config.json': '{' });
  const result = init(broken, '--yes');
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/^error: .*not valid JSON/);
  expect(existsSync(resolve(broken, 'CLAUDE.md'))).toBe(false);
});
