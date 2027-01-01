// The generated plugin, driven the way Claude Code would, without any model.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { pluginFiles } from '../src/plugin.js';
import { diagnose } from '../src/doctor.js';
import { readVersion } from '../src/version.js';
import { project } from './helpers.js';

const plugin = resolve('plugin');
const SESSION = 'session-1';
afterEach(() => vi.unstubAllEnvs());

const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const listed = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name !== '.DS_Store')
    .map((e) => relative(resolve('.'), join(e.parentPath, e.name)).replaceAll('\\', '/'));

test('the committed plugin and marketplace are up to date', () => {
  const wanted = pluginFiles();
  const committed = [...listed('plugin'), ...listed('.claude-plugin')].sort();
  expect(committed, 'run `npm run plugin`').toEqual(Object.keys(wanted).sort());
  for (const [path, content] of Object.entries(wanted)) expect(read(path), `${path}: run \`npm run plugin\``).toBe(content);
});

test('the plugin has the package version, namespaced agents and matchers for both names', () => {
  expect(JSON.parse(read('plugin/.claude-plugin/plugin.json')).version).toBe(readVersion());
  const skill = read('plugin/skills/crewloop/SKILL.md');
  expect(skill).toContain('node "${CLAUDE_PLUGIN_ROOT}/runtime/cli.js" <command>');
  expect(skill).not.toContain('.crewloop/runtime');
  expect(skill).not.toMatch(/`crewloop-(worker|tester|evaluator|scout)`/);
  const { hooks } = JSON.parse(read('plugin/hooks/hooks.json'));
  for (const event of ['SubagentStart', 'SubagentStop']) {
    const matcher = new RegExp(hooks[event][0].matcher);
    expect(matcher.test('crewloop-worker') && matcher.test('crewloop:crewloop-worker'), event).toBe(true);
  }
});

function setup() {
  const check = "process.exit(require('fs').readFileSync('code.js','utf8').includes('BUG') ? 1 : 0)";
  const root = project({ 'code.js': 'ok\n', 'check.cjs': check, 'package.json': '{"scripts":{"test":"node check.cjs"}}', 'src/a.txt': 'a\n' });
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_CONFIG_DIR: project() };
  delete (env as Record<string, string | undefined>).CLAUDE_PROJECT_DIR;
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'start');
  const cli = (args: string[], cwd = root) =>
    spawnSync(process.execPath, [join(plugin, 'runtime/cli.js'), ...args], { cwd, env, encoding: 'utf8' }).stdout;
  const hook = (event: object) => {
    const out = spawnSync(process.execPath, [join(plugin, 'runtime/hook.js')], {
      cwd: root,
      env: { ...env, CLAUDE_PROJECT_DIR: root },
      encoding: 'utf8',
      input: JSON.stringify({ session_id: SESSION, cwd: root, ...event }),
    }).stdout;
    return out ? JSON.parse(out) : undefined;
  };
  const start = (role: string) =>
    hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: `crewloop:crewloop-${role}` } });
  const report = (role: string, message: string) => {
    const agent = { agent_type: `crewloop:crewloop-${role}`, agent_id: role };
    hook({ hook_event_name: 'SubagentStart', ...agent });
    return hook({ hook_event_name: 'SubagentStop', ...agent, last_assistant_message: message });
  };
  return { root, cli, hook, start, report };
}

test('a full run works in a project with no setup', () => {
  const { root, cli, hook, start, report } = setup();
  expect(start('worker')).toBeUndefined();

  const out = cli(['start', 'full', 'thing']);
  expect(out).toContain('Created .crewloop/.gitignore and .crewloop/config.json. Checks: test "npm run test".');
  expect(out).toContain('start crewloop:crewloop-worker');
  expect(read(join(root, '.crewloop/.gitignore'))).toContain('runs/');
  const folder = /Run folder: (.+)/.exec(out)![1]!;
  writeFileSync(join(root, folder, 'contract.md'), '1. It works.\nPart 1: code.js\n');

  expect(start('tester').hookSpecificOutput.permissionDecisionReason).toContain('Start crewloop:crewloop-worker');
  expect(start('worker')).toBeUndefined();
  const stray = hook({
    hook_event_name: 'PreToolUse', tool_name: 'Edit', agent_type: 'crewloop:crewloop-worker', agent_id: 'worker',
    tool_input: { file_path: join(root, 'check.cjs') },
  });
  expect(stray.hookSpecificOutput.permissionDecision).toBe('deny');
  writeFileSync(join(root, 'code.js'), 'better\n');
  report('worker', 'STATUS: done');
  const next = hook({ hook_event_name: 'UserPromptSubmit' }).hookSpecificOutput.additionalContext;
  const command = `node "${join(plugin, 'runtime/cli.js').replaceAll('\\', '/')}"`;
  expect(next).toContain(`${command} gate`);
  expect(hook({ hook_event_name: 'Stop' }).reason).toContain(`${command} pause`);

  expect(cli(['gate'])).toContain('Start crewloop:crewloop-tester');
  expect(start('tester')).toBeUndefined();
  report('tester', '{"verdict":"pass","failures":[]}');
  expect(start('evaluator')).toBeUndefined();
  report('evaluator', '{"criteria":90,"correctness":90,"quality":90,"security":90,"unmet":[],"critical":[],"fixes":[]}');
  // From a subfolder, the same project is found.
  expect(cli(['finish'], join(root, 'src'))).toContain('Run complete: full tier');
});

test('start keeps what the project already has', () => {
  const { root, cli } = setup();
  cli(['start', 'trivial', 'one']);
  const file = join(root, '.crewloop/config.json');
  const mine = read(file).replace('"workers": 3', '"workers": 1');
  writeFileSync(file, mine);
  expect(cli(['start', 'trivial', 'two'])).not.toContain('Created');
  expect(read(file)).toBe(mine);
});

test('with a project install, plugin hooks do nothing and doctor warns', () => {
  const { root, hook, start } = setup();
  const env = { ...process.env, CLAUDE_CONFIG_DIR: project() };
  expect(spawnSync(process.execPath, [resolve('dist/bin.js'), 'init', '--yes'], { cwd: root, env }).status).toBe(0);
  // Its own hooks would refuse this.
  expect(start('worker')).toBeUndefined();
  expect(hook({ hook_event_name: 'Stop' })).toBeUndefined();

  vi.stubEnv('CLAUDE_CONFIG_DIR', env.CLAUDE_CONFIG_DIR);
  const warned = () => diagnose(root).warnings.filter((w) => w.includes('crewloop@crewloop'));
  expect(warned()).toEqual([]);
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), '{"enabledPlugins":{"crewloop@crewloop":true}}');
  expect(warned()).toHaveLength(1);
  writeFileSync(join(root, '.claude/settings.local.json'), '{"enabledPlugins":{"crewloop@crewloop":false}}');
  expect(warned()).toEqual([]);
});

test('the project install also recognises plugin agent names', () => {
  const { root } = setup();
  spawnSync(process.execPath, [resolve('dist/bin.js'), 'init', '--yes'], { cwd: root });
  const out = spawnSync(process.execPath, [join(root, '.crewloop/runtime/hook.js')], {
    cwd: root,
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    encoding: 'utf8',
    input: JSON.stringify({ session_id: SESSION, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'crewloop:crewloop-worker' } }),
  }).stdout;
  expect(out).toContain('node .crewloop/runtime/cli.js start');
});

test('doctor accepts a project only the plugin set up', () => {
  const { root, cli } = setup();
  cli(['start', 'trivial', 'one']);
  const home = project({ 'settings.json': '{"enabledPlugins":{"crewloop@crewloop":true}}' });
  vi.stubEnv('CLAUDE_CONFIG_DIR', home);
  expect(diagnose(root)).toMatchObject({ problems: [], warnings: [] });
});

const firstStart = (cwd: string, env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [join(plugin, 'runtime/cli.js'), 'start', 'trivial', 'x'], {
    cwd,
    env: { ...process.env, CLAUDE_PROJECT_DIR: '', ...env },
    encoding: 'utf8',
  });

test('a first start below the repository top writes nothing and says where to run it', () => {
  const root = project({ 'pkg/a.txt': 'a\n' });
  spawnSync('git', ['init', '-q'], { cwd: root });
  const done = firstStart(join(root, 'pkg'));
  expect(done.status).not.toBe(0);
  expect(done.stderr + done.stdout).toContain('Run this from');
  expect(existsSync(join(root, 'pkg', '.crewloop'))).toBe(false);
  expect(existsSync(join(root, '.crewloop'))).toBe(false);
});

test('setup refuses the home folder without a stack trace', () => {
  const home = project();
  const done = firstStart(home, { HOME: home, USERPROFILE: home });
  expect(done.stderr + done.stdout).toContain('home folder');
  expect(done.stderr).not.toContain('at ');
  expect(existsSync(join(home, '.crewloop'))).toBe(false);
});

// Making a link needs extra rights on Windows.
test.skipIf(process.platform === 'win32')('setup refuses a .crewloop that leads outside the project', () => {
  const root = project();
  const outside = project();
  symlinkSync(outside, join(root, '.crewloop'));
  const done = firstStart(root);
  expect(done.stderr + done.stdout).toContain('outside the project');
  expect(existsSync(join(outside, 'config.json'))).toBe(false);
});
