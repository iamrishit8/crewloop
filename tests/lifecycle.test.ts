import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { project } from './helpers.js';

const bin = resolve('dist/bin.js');
const run = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8' });
const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');
const write = (root: string, path: string, text: string) => writeFileSync(join(root, path), text);
const append = (root: string, path: string, text: string) => write(root, path, read(root, path) + text);
const exists = (root: string, path: string) => existsSync(join(root, path));
const files = (root: string) =>
  Object.fromEntries(
    (readdirSync(root, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[])
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .map((path) => [path.slice(root.length + 1), readFileSync(path, 'utf8')]),
  );
const installed = (given: Record<string, string> = {}) => {
  const root = project(given);
  expect(run(root, 'init', '--yes').status).toBe(0);
  return root;
};

const AGENT = '.claude/agents/crewloop-worker.md';
const SETTINGS = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] } };

test.each([
  ['LF', '# Mine\n\nRules.\n'],
  ['CRLF', '# Mine\r\n\r\nRules.\r\n'],
  ['no final newline', '# Mine'],
])('install, edit, update, uninstall leaves user content as it was (%s)', (_, claude) => {
  const eol = claude.includes('\r\n') ? '\r\n' : '\n';
  const settings = (JSON.stringify(SETTINGS, null, 2) + '\n').replace(/\n/g, eol);
  const given = { 'CLAUDE.md': claude, '.claude/settings.json': settings, '.claude/agents/mine.md': 'mine\n' };
  const root = installed(given);
  expect(run(root, 'update').stdout).toContain('Already up to date');
  expect(run(root, 'uninstall', '--yes').status).toBe(0);
  expect(files(root)).toEqual(
    Object.fromEntries(Object.entries(given).map(([path, text]) => [join(path), text])),
  );
  expect(exists(root, '.crewloop')).toBe(false);
  expect(exists(root, '.claude/skills')).toBe(false);
});

test('leaves an empty project empty', () => {
  const root = installed();
  expect(run(root, 'uninstall', '--yes').status).toBe(0);
  expect(readdirSync(root)).toEqual([]);
});

test('update restores a missing file and keeps edits unless forced', () => {
  const root = installed();
  write(root, AGENT, 'edited');
  rmSync(join(root, '.claude/skills/crewloop/SKILL.md'));
  const before = files(root);
  expect(run(root, 'update', '--dry-run').status).toBe(0);
  expect(files(root)).toEqual(before);

  expect(run(root, 'update').status).toBe(0);
  expect(read(root, AGENT)).toBe('edited');
  expect(exists(root, '.claude/skills/crewloop/SKILL.md')).toBe(true);
  run(root, 'update', '--force');
  expect(read(root, AGENT)).toContain('crewloop-worker');
  expect(exists(root, '.crewloop/backups')).toBe(true);
});

test('a user hook added after ours does not make the install outdated', () => {
  const root = installed();
  const settings = JSON.parse(read(root, '.claude/settings.json'));
  settings.hooks.Stop.push(...SETTINGS.hooks.Stop);
  write(root, '.claude/settings.json', JSON.stringify(settings, null, 2) + '\n');
  const before = files(root);
  const doctor = run(root, 'doctor');
  expect(doctor.status).toBe(0);
  expect(doctor.stdout + doctor.stderr).not.toContain('outdated');
  expect(run(root, 'update').stdout).toContain('Already up to date');
  expect(files(root)).toEqual(before);
});

test('update and config refuse a project without Crewloop', () => {
  const root = project();
  for (const args of [['update'], ['config', 'workers', '2']]) {
    const result = run(root, ...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('crewloop init');
  }
  expect(run(root, 'uninstall', '--yes').status).toBe(0);
  expect(readdirSync(root)).toEqual([]);
});

test('config sets one value and rejects bad ones without writing', () => {
  const root = installed();
  const config = () => JSON.parse(read(root, '.crewloop/config.json'));
  for (const [key, value] of [
    ['workers', '2'],
    ['scout', 'true'],
    ['profile', 'quality'],
    ['commands.test', 'node --test'],
    ['models.worker.model', 'haiku'],
  ] as const) {
    expect(run(root, 'config', key, value).status, key).toBe(0);
  }
  expect(config()).toMatchObject({ workers: 2, scout: true, commands: { test: 'node --test' } });
  expect(config().models.worker.model).toBe('haiku');
  expect(read(root, AGENT)).toContain('model: haiku');
  expect(exists(root, '.claude/agents/crewloop-scout.md')).toBe(true);
  run(root, 'config', 'profile', 'economy');
  expect(config().models.worker.model).toBe('sonnet');

  const before = files(root);
  for (const args of [
    ['workers', '9'],
    ['workers', 'two'],
    ['scout', 'yes'],
    ['profile', 'toString'],
    ['version', '2'],
    ['models.__proto__.model', 'x'],
    ['models.worker.model.x', 'x'],
    ['commands.test.', 'x'],
    ['commands.test..bogus', 'x'],
    ['models.worker.model.', 'x'],
    ['models.worker.model..zz', 'x'],
    ['models.worker.effort', 'huge'],
    ['workers'],
    [],
  ]) {
    expect(run(root, 'config', ...args).status, args.join(' ')).toBe(1);
  }
  expect(files(root)).toEqual(before);
});

test('config adds, changes and removes custom checks, which other commands keep', () => {
  const root = installed();
  const commands = () => JSON.parse(read(root, '.crewloop/config.json')).commands;
  const ok = (...args: string[]) => expect(run(root, ...args).status, args.join(' ')).toBe(0);

  ok('config', 'commands.build', 'npm run build');
  ok('config', 'commands.build', 'make');
  ok('config', 'commands.e2e-ui', 'make e2e');
  ok('config', 'workers', '2');
  ok('update');
  ok('init', '--yes');
  expect(commands()).toMatchObject({ build: 'make', 'e2e-ui': 'make e2e' });

  ok('config', 'commands.build', '');
  ok('config', 'commands.test', '');
  expect(commands()).not.toHaveProperty('build');
  expect(commands().test).toBe('');

  const before = files(root);
  for (const key of ['commands.2e', 'commands.__proto__', 'commands.a b']) {
    expect(run(root, 'config', key, 'x').status, key).toBe(1);
  }
  expect(files(root)).toEqual(before);
});

test('doctor reports faults, not edits, and writes nothing', () => {
  const root = installed();
  expect(run(root, 'doctor').stdout).toContain('No problems found');
  write(root, AGENT, 'edited');
  write(root, 'eslint.config.js', 'export default [];\n');
  write(root, '.prettierrc', '{}');
  write(root, '.prettierignore', '.crewloop/\n');
  const warned = run(root, 'doctor');
  expect(warned.status).toBe(0);
  expect(warned.stdout).toContain('ESLint');
  expect(warned.stdout).not.toContain('Prettier');

  rmSync(join(root, '.crewloop/runtime/hook.js'));
  write(root, 'CLAUDE.md', 'mine\n');
  write(root, '.claude/settings.json', '{');
  const before = files(root);
  const broken = run(root, 'doctor');
  expect(broken.status).toBe(1);
  for (const text of ['hook.js', 'crewloop section is missing', 'not valid JSON']) {
    expect(broken.stdout).toContain(text);
  }
  expect(files(root)).toEqual(before);

  write(root, '.crewloop/config.json', '{');
  expect(run(root, 'doctor').stdout).toContain('config.json is not valid JSON');
  expect(run(project(), 'doctor').status).toBe(1);
});

test.each(['prettier', '@biomejs/biome'])('doctor warns about %s installed without a config file', (name) => {
  const root = installed({ 'package.json': JSON.stringify({ devDependencies: { [name]: '1' } }) });
  const result = run(root, 'doctor');
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("doesn't ignore .crewloop/");
});

test('doctor accepts Prettier skipping .crewloop/ through .gitignore', () => {
  const root = installed({
    'package.json': JSON.stringify({ devDependencies: { prettier: '3' } }),
    '.gitignore': '.crewloop/\n',
  });
  expect(run(root, 'doctor').stdout).not.toContain("doesn't ignore .crewloop/");
});

test.each(['\t', '    '])('install then uninstall keeps settings.json indented with %j', (indent) => {
  const original = JSON.stringify(SETTINGS, null, indent) + '\n';
  const root = installed({ '.claude/settings.json': original });
  expect(run(root, 'uninstall', '--yes').status).toBe(0);
  expect(read(root, '.claude/settings.json')).toBe(original);
});

test('uninstall asks, and keeps what the user changed', () => {
  const root = installed();
  write(root, AGENT, 'edited');
  append(root, 'learning.md', '- [a] b\n');
  write(root, 'CLAUDE.md', read(root, 'CLAUDE.md').replace('## Crewloop', '## Ours'));
  const before = files(root);
  expect(run(root, 'uninstall').stderr).toContain('--yes');
  expect(run(root, 'uninstall', '--dry-run').status).toBe(0);
  expect(files(root)).toEqual(before);

  const removal = run(root, 'uninstall', '--yes');
  expect(removal.status).toBe(0);
  expect(removal.stdout).toContain('Delete them yourself');
  expect(removal.stdout).not.toContain('--force');
  expect(read(root, AGENT)).toBe('edited');
  expect(read(root, 'CLAUDE.md')).toContain('## Ours');
  expect(read(root, 'learning.md')).toContain('- [a] b');
  expect(exists(root, 'decisions.md')).toBe(false);
  expect(exists(root, '.crewloop')).toBe(false);
});

test('uninstall --force backs up edits and keeps backups ignored', () => {
  const root = installed({ 'CLAUDE.md': '# Mine\n' });
  write(root, AGENT, 'edited');
  write(root, 'CLAUDE.md', read(root, 'CLAUDE.md').replace('## Crewloop', '## Ours'));
  expect(run(root, 'uninstall', '--yes', '--force').status).toBe(0);
  expect(read(root, 'CLAUDE.md')).toBe('# Mine\n');
  expect(exists(root, AGENT)).toBe(false);
  const [stamp] = readdirSync(join(root, '.crewloop/backups'));
  expect(read(root, `.crewloop/backups/${stamp}/${AGENT}`)).toBe('edited');
  expect(readdirSync(join(root, '.crewloop')).sort()).toEqual(['.gitignore', 'backups']);
});

test('uninstall removes nothing when settings.json is broken', () => {
  const root = installed();
  write(root, '.claude/settings.json', '{');
  const before = files(root);
  const result = run(root, 'uninstall', '--yes');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('nothing was removed');
  expect(files(root)).toEqual(before);
});

test.each([{ Stop: {} }, { Stop: [null] }, { Stop: [{ hooks: {} }] }, []])(
  'treats malformed hooks %j as invalid settings and leaves them alone',
  (hooks) => {
    const root = installed();
    const text = JSON.stringify({ hooks });
    write(root, '.claude/settings.json', text);
    const checked = run(root, 'doctor');
    expect(checked.status).toBe(1);
    expect(checked.stdout).toContain('malformed');
    for (const args of [['update'], ['init', '--yes']]) expect(run(root, ...args).status).toBe(0);
    expect(run(root, 'uninstall', '--yes').stderr).toContain('nothing was removed');
    expect(read(root, '.claude/settings.json')).toBe(text);
  },
);

// Creating symlinks needs extra rights on Windows.
test.skipIf(process.platform === 'win32')('uninstall edits a linked settings file rather than deleting the link', () => {
  const root = project({ 'shared.json': '{}' });
  mkdirSync(join(root, '.claude'));
  symlinkSync(join(root, 'shared.json'), join(root, '.claude/settings.json'));
  expect(run(root, 'init', '--yes').status).toBe(0);
  expect(run(root, 'uninstall', '--yes').status).toBe(0);
  expect(lstatSync(join(root, '.claude/settings.json')).isSymbolicLink()).toBe(true);
  expect(JSON.parse(read(root, 'shared.json'))).toEqual({});
});

// Creating symlinks needs extra rights on Windows.
test.skipIf(process.platform === 'win32')('uninstall removes nothing when a path leads outside', () => {
  const outside = project({ 'keep.txt': 'x' });
  const root = installed();
  rmSync(join(root, '.crewloop/runs'), { recursive: true, force: true });
  symlinkSync(outside, join(root, '.crewloop/runs'));
  const before = read(root, 'CLAUDE.md');
  expect(run(root, 'uninstall', '--yes').status).toBe(1);
  expect(read(root, 'CLAUDE.md')).toBe(before);
  expect(read(outside, 'keep.txt')).toBe('x');
});


test('an install with the earlier hook matcher is upgraded to one set of hooks', () => {
  const root = installed({ '.claude/settings.json': JSON.stringify(SETTINGS) });
  const current = read(root, '.claude/settings.json');
  const old = current.replace('Agent|SubagentHandback|Edit|Write|NotebookEdit', 'Agent|SubagentHandback');
  expect(old).not.toBe(current);
  write(root, '.claude/settings.json', old);
  expect(run(root, 'update').status).toBe(0);
  expect(read(root, '.claude/settings.json')).toBe(current);
  write(root, '.claude/settings.json', old);
  expect(run(root, 'init', '--yes').status).toBe(0);
  expect(read(root, '.claude/settings.json')).toBe(current);
  expect(run(root, 'uninstall', '--yes').status).toBe(0);
  expect(JSON.parse(read(root, '.claude/settings.json'))).toEqual(SETTINGS);
});

test('update adds the next-step hooks to an earlier install, keeping the user\'s own', () => {
  const mine = { hooks: [{ type: 'command', command: 'mine' }] };
  const root = installed({ '.claude/settings.json': JSON.stringify({ hooks: { UserPromptSubmit: [mine], PostToolUse: [mine] } }) });
  const current = JSON.parse(read(root, '.claude/settings.json'));
  expect(current.hooks.UserPromptSubmit).toHaveLength(2);
  expect(current.hooks.PostToolUse).toMatchObject([mine, { matcher: 'Agent' }]);

  write(root, '.claude/settings.json', JSON.stringify({ hooks: { UserPromptSubmit: [mine], PostToolUse: [mine] } }));
  expect(run(root, 'update').status).toBe(0);
  expect(JSON.parse(read(root, '.claude/settings.json'))).toEqual(current);
  expect(run(root, 'uninstall', '--yes').status).toBe(0);
  expect(JSON.parse(read(root, '.claude/settings.json')).hooks).toEqual({ UserPromptSubmit: [mine], PostToolUse: [mine] });
});
