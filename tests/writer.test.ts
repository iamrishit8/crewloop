import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { Artifact } from '../src/templates.js';
import { applyChanges, checkInside, planChanges } from '../src/writer.js';
import { project } from './helpers.js';

const block = (text: string): Artifact => ({
  path: 'CLAUDE.md',
  kind: 'block',
  content: `<!-- crewloop:start -->\n${text}\n<!-- crewloop:end -->`,
});
const owned = (content: string): Artifact => ({ path: 'a/agent.md', kind: 'owned', content });

function install(root: string, wanted: Artifact[], force = false) {
  const changes = planChanges(root, wanted, force);
  applyChanges(root, changes);
  return changes.map((c) => c.action);
}
const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');

test('adds to an existing CLAUDE.md and updates only its own section', () => {
  const root = project({ 'CLAUDE.md': '# Mine\n' });
  install(root, [block('v1')]);
  writeFileSync(join(root, 'CLAUDE.md'), read(root, 'CLAUDE.md') + 'after\n');

  expect(install(root, [block('v2')])).toEqual(['update']);
  expect(read(root, 'CLAUDE.md')).toBe(
    '# Mine\n\n<!-- crewloop:start -->\nv2\n<!-- crewloop:end -->\nafter\n',
  );
});

test('keeps Windows line endings and settles after one run', () => {
  const root = project({ 'CLAUDE.md': '# Mine\r\n' });
  install(root, [block('a\nb')]);
  expect(read(root, 'CLAUDE.md')).not.toMatch(/[^\r]\n/);
  expect(install(root, [block('a\nb')])).toEqual(['unchanged']);
});

test('keeps user edits unless forced, and backs them up when forced', () => {
  const root = project();
  install(root, [owned('v1'), block('v1')]);
  writeFileSync(join(root, 'a/agent.md'), 'edited');
  writeFileSync(join(root, 'CLAUDE.md'), read(root, 'CLAUDE.md').replace('v1', 'edited'));

  expect(install(root, [owned('v2'), block('v2')])).toEqual(['keep', 'keep']);
  // A second run must still see them as edited, not adopt them.
  expect(install(root, [owned('v2'), block('v2')])).toEqual(['keep', 'keep']);
  expect(read(root, 'a/agent.md')).toBe('edited');

  expect(install(root, [owned('v2'), block('v2')], true)).toEqual(['update', 'update']);
  const [stamp] = readdirSync(join(root, '.crewloop/backups'));
  expect(read(root, `.crewloop/backups/${stamp}/a/agent.md`)).toBe('edited');
});

test('leaves a same-named file it did not write', () => {
  const root = project({ 'a/agent.md': 'theirs' });
  expect(install(root, [owned('ours')])).toEqual(['keep']);
  expect(read(root, 'a/agent.md')).toBe('theirs');
});

test('removes a file it no longer needs, but not an edited one', () => {
  const root = project();
  install(root, [owned('v1')]);
  expect(install(root, [])).toEqual(['remove']);
  expect(existsSync(join(root, 'a/agent.md'))).toBe(false);

  install(root, [owned('v1')]);
  writeFileSync(join(root, 'a/agent.md'), 'edited');
  expect(install(root, [])).toEqual(['keep']);
});

test('ignores manifest paths that leave the project', () => {
  const outside = project({ 'victim.md': 'x' });
  const root = project();
  install(root, []);
  writeFileSync(
    join(root, '.crewloop/manifest.json'),
    JSON.stringify({ files: { [`../${outside.split(/[\\/]/).pop()}/victim.md`]: 'x' } }),
  );
  expect(planChanges(root, [])).toEqual([]);
});

// Creating symlinks needs extra rights on Windows.
test.skipIf(process.platform === 'win32')('refuses to write through a link out of the project', () => {
  const outside = project({ 'shared.md': 'shared' });
  const root = project();
  symlinkSync(join(outside, 'shared.md'), join(root, 'CLAUDE.md'));
  expect(() => planChanges(root, [block('v1')])).toThrow('outside the project');
});

test.skipIf(process.platform === 'win32').each([
  ['a file', 'CLAUDE.md', 'missing.md', 'CLAUDE.md'],
  ['a folder', '.claude', 'missing', '.claude/settings.json'],
  ['a parent of the target', 'CLAUDE.md', 'no/such/file.md', 'CLAUDE.md'],
])('refuses a dangling link out of the project, as %s', (_, link, target, path) => {
  const outside = project();
  const root = project();
  symlinkSync(join(outside, target), join(root, link));
  expect(() => checkInside(root, path)).toThrow('outside the project');
});

test.skipIf(process.platform === 'win32')('follows a dangling link as the system would', () => {
  const outside = project({ 'dir/x': '' });
  const root = project();
  symlinkSync(join(outside, 'dir'), join(root, 'out'));
  symlinkSync('out/../new.md', join(root, 'CLAUDE.md'));
  expect(() => checkInside(root, 'CLAUDE.md')).toThrow('outside the project');
  symlinkSync('later.md', join(root, 'inside.md'));
  expect(() => checkInside(root, 'inside.md')).not.toThrow();
});

const hooks: Artifact = {
  path: '.claude/settings.json',
  kind: 'hooks',
  content: JSON.stringify({ Stop: [{ hooks: [{ args: ['x/.crewloop/runtime/hook.js'] }] }] }),
};

test('merges hooks beside existing settings, without duplicating them', () => {
  const mine = { model: 'opus', hooks: { Stop: [{ hooks: [{ command: 'mine' }] }] } };
  const root = project({ '.claude/settings.json': JSON.stringify(mine) });
  expect(install(root, [hooks])).toEqual(['update']);
  expect(install(root, [hooks])).toEqual(['unchanged']);

  const merged = JSON.parse(read(root, '.claude/settings.json'));
  expect(merged.model).toBe('opus');
  expect(merged.hooks.Stop).toHaveLength(2);
  expect(merged.hooks.Stop[0]).toEqual(mine.hooks.Stop[0]);
});

test.each([
  ['a group after ours', [{ hooks: [{ args: ['x/.crewloop/runtime/hook.js'] }] }, { hooks: [{ command: 'mine' }] }]],
  ['a hook in our group', [{ hooks: [{ args: ['x/.crewloop/runtime/hook.js'] }, { command: 'mine' }] }]],
])('treats current hooks as unchanged when the user adds %s', (_, Stop) => {
  const text = JSON.stringify({ hooks: { Stop } });
  const root = project({ '.claude/settings.json': text });
  expect(install(root, [hooks])).toEqual(['unchanged']);
  expect(read(root, '.claude/settings.json')).toBe(text);
});

test('replaces outdated hooks and keeps a user hook added after them', () => {
  const mine = { hooks: [{ command: 'mine' }] };
  const old = { hooks: [{ args: ['old/.crewloop/runtime/hook.js'] }] };
  const root = project({ '.claude/settings.json': JSON.stringify({ hooks: { Stop: [old, mine] } }) });
  expect(install(root, [hooks])).toEqual(['update']);
  const { Stop } = JSON.parse(read(root, '.claude/settings.json')).hooks;
  expect(Stop).toEqual([mine, ...JSON.parse(hooks.content).Stop]);
});

test('leaves an unreadable settings file alone and says so', () => {
  const root = project({ '.claude/settings.json': '{ // comment' });
  const [change] = planChanges(root, [hooks]);
  expect(change).toMatchObject({ action: 'keep', reason: expect.stringContaining('NOT installed') });
});
