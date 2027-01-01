// Drives `crewloop auto` with a stand-in for claude, so no model is ever called.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { judgeUsage, run } from '../src/auto/runner.js';
import { reader, type Seen } from '../src/auto/session.js';
import { AUTO_DEFAULTS, defaultConfig, parseConfig } from '../src/config.js';
import { confirmWrite } from '../src/wizard.js';
import { project } from './helpers.js';

vi.mock('../src/wizard.js', () => ({ confirmWrite: vi.fn() }));

/**
 * One behaviour per session, from plan.json; the last repeats. It works through the installed
 * scripts, as a real session would, and records its arguments in log.jsonl.
 */
const STAND_IN = `
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const here = import.meta.dirname;
const args = process.argv.slice(2);
const after = (flag) => args[args.indexOf(flag) + 1];
const session = after('--session-id');
const prompt = after('-p');
appendFileSync(join(here, 'log.jsonl'), JSON.stringify(args) + '\\n');
const count = readFileSync(join(here, 'log.jsonl'), 'utf8').trim().split('\\n').length;
const plan = JSON.parse(readFileSync(join(here, 'plan.json'), 'utf8'));
const does = plan[Math.min(count, plan.length) - 1];
const emit = (event) => console.log(JSON.stringify(event));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const env = { ...process.env, CLAUDE_CODE_SESSION_ID: session, CLAUDE_PROJECT_DIR: process.cwd() };
const cli = (...words) => spawnSync(process.execPath, ['.crewloop/runtime/cli.js', ...words], { env, encoding: 'utf8' });
const hook = (event) => spawnSync(process.execPath, ['.crewloop/runtime/hook.js'], {
  env, input: JSON.stringify({ session_id: session, cwd: process.cwd(), agent_type: 'crewloop-worker', agent_id: 'a', ...event }),
});

const usage = () => does.usage && emit({ type: 'rate_limit_event', rate_limit_info: {
  status: does.usage.status ?? 'allowed',
  isUsingOverage: does.usage.overage ?? false,
  unifiedWindows: {
    five_hour: { utilization: does.usage.five ?? 0.1, resetsAt: Math.ceil(Date.now() / 1000) + (does.usage.resetsIn ?? 1) },
    seven_day: { utilization: does.usage.week ?? 0.1 },
  },
} });
// Said mid-session, before the run moves on, or else once the work is done.
if (does.early) {
  usage();
  await sleep(600);
}
if (does.list) {
  emit({ type: 'result', result: does.list });
  process.exit(0);
}
// Run IDs are only unique to the second.
if (does.again) await sleep(1100);
// Told of an unfinished run, it continues that instead of starting one, unless asked to misbehave.
if (does.start && (does.again || !prompt.includes('cli.js status'))) cli('start', does.start, 'task');
if (does.change !== false) writeFileSync('change-' + count + '.txt', 'x');
if (does.switch) spawnSync('git', ['checkout', '-q', '-b', 'other']);
if (does.leave) {
  // Outlives the session unless the runner ends it. The ID is kept outside the project.
  const left = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, '..', 'left.pid'), String(left.pid));
  left.unref();
}
if (does.spend) {
  const folder = join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'p');
  mkdirSync(folder, { recursive: true });
  appendFileSync(join(folder, session + '.jsonl'), JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(),
    message: { id: 'spent', model: 'm', usage: { output_tokens: does.spend } } }) + '\\n');
}
if (does.worker) hook({ hook_event_name: 'SubagentStart' });
if (does.ghost) hook({ hook_event_name: 'SubagentStop', agent_type: 'crewloop-tester', agent_id: 'ghost', last_assistant_message: 'x' });
if (does.context) emit({ type: 'assistant', parent_tool_use_id: null, message: {
  model: 'm', usage: { input_tokens: 1, cache_read_input_tokens: does.context, cache_creation_input_tokens: 1 },
} });
if (does.ready) {
  writeFileSync(join(here, 'ready'), '');
  const control = join(process.cwd(), '.crewloop/auto/control');
  while (!existsSync(control)) await sleep(50);
}
if (does.worker) {
  // Long enough for the runner to end the session, if it wrongly did so mid-step.
  await sleep(700);
  writeFileSync(join(here, 'worker-finished'), '');
  hook({ hook_event_name: 'SubagentStop', last_assistant_message: 'STATUS: done' });
}
if (does.hang) await sleep(20000);
if (does.finish) {
  // A solo run needs the gate and one review first.
  cli('gate');
  const review = { agent_type: 'crewloop-evaluator', agent_id: 'e' };
  hook({ hook_event_name: 'SubagentStart', ...review });
  hook({ hook_event_name: 'SubagentStop', ...review, last_assistant_message: JSON.stringify(
    { criteria: 100, correctness: 100, quality: 100, security: 100, unmet: [], critical: [], fixes: [] }) });
  cli('finish');
}
// Anything done after the run finished, such as writing a file or changing a setting.
for (const [path, text] of Object.entries(does.after ?? {})) writeFileSync(path, text);
if (does.stage) spawnSync('git', ['add', '--', does.stage]);
if (does.cancel) writeFileSync('.crewloop/auto/control', 'cancel');
if (!does.early) usage();
emit({ type: 'result', result: 'Worked.\\nHANDOFF: note ' + count + (prompt.includes('cli.js status') ? ' continued' : ''),
  modelUsage: { m: { contextWindow: does.window ?? 200000 } } });
`;

const DONE = { start: 'solo', finish: true };

function git(cwd: string, ...args: string[]) {
  return spawnSync('git', args, { cwd, encoding: 'utf8' }).stdout.trim();
}

function setup(plan: object[], tasks = ['one', 'two', 'three'], auto: object = {}, folder = '') {
  const repository = project({});
  const root = join(repository, folder);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'check.cjs'), '');
  writeFileSync(join(root, 'package.json'), '{"scripts":{"test":"node check.cjs"}}');
  const stub = project({ 'claude.mjs': STAND_IN, 'plan.json': JSON.stringify(plan) });
  const env = { ...process.env, CLAUDE_BIN: join(stub, 'claude.mjs'), CLAUDE_PROJECT_DIR: root, CLAUDE_CONFIG_DIR: join(stub, 'claude') };
  const bin = resolve('dist/bin.js');
  const cli = (...args: string[]) => {
    const done = spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: 'utf8', env });
    return { out: done.stdout + done.stderr, code: done.status };
  };
  cli('init', '--yes');
  const path = join(root, '.crewloop/config.json');
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), auto }));
  git(repository, 'init', '-q');
  for (const [key, value] of [['user.name', 't'], ['user.email', 't@t'], ['commit.gpgsign', 'false']]) {
    git(root, 'config', key!, value!);
  }
  git(repository, 'add', '-A');
  git(repository, 'commit', '-qm', 'start');
  const file = (name: string) => join(root, '.crewloop/auto', name);
  const list = (names: string[]) => {
    mkdirSync(file(''), { recursive: true });
    writeFileSync(file('tasks.md'), `# Tasks\n\n${names.map((t) => `- [ ] ${t}`).join('\n')}\n`);
  };
  list(tasks);
  const sessions = (): string[][] =>
    existsSync(join(stub, 'log.jsonl'))
      ? readFileSync(join(stub, 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      : [];
  const prompts = () => sessions().map((args) => args[1]!);
  const state = () => JSON.parse(readFileSync(file('state.json'), 'utf8'));
  const tasksNow = () => readFileSync(file('tasks.md'), 'utf8');
  const commits = () => git(root, 'log', '--format=%B', 'HEAD').split('\n').filter((l) => l && l !== 'start');
  const runs = () => {
    const folder = join(root, '.crewloop/runs');
    return readdirSync(folder)
      .filter((id) => !id.startsWith('.'))
      .map((id) => JSON.parse(readFileSync(join(folder, id, 'state.json'), 'utf8')));
  };
  /** Starts the runner, waits for the session to be under way, then does `then`. */
  const during = async (then: () => void) => {
    const child = spawn(process.execPath, [bin, 'auto', 'run', '--yes'], { cwd: root, env });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (out += chunk));
    const ended = new Promise<void>((done) => child.on('close', () => done()));
    const ready = join(stub, 'ready');
    for (let i = 0; i < 400 && !existsSync(ready); i++) await new Promise((done) => setTimeout(done, 50));
    expect(existsSync(ready), out).toBe(true);
    then();
    await ended;
    return out;
  };
  return { root, stub, cli, sessions, prompts, state, tasksNow, commits, runs, during, list };
}

const auto = (t: ReturnType<typeof setup>, ...args: string[]) => t.cli('auto', ...args);

test('three tasks run in three sessions, with three commits and the handoff carried over', () => {
  const t = setup([DONE]);
  const start = git(t.root, 'branch', '--show-current');
  const { out, code } = auto(t, 'run', '--yes');
  expect(code, out).toBe(0);
  expect(t.sessions()).toHaveLength(3);
  expect(git(t.root, 'branch', '--show-current')).toMatch(/^crewloop\/auto-\d{8}$/);
  expect(git(t.root, 'branch', '--show-current')).not.toBe(start);
  expect(t.commits()).toEqual(['feat: three', 'feat: two', 'feat: one']);
  expect(t.tasksNow()).not.toContain('[ ]');
  expect(t.state().status).toBe('done');
  expect(t.prompts()[0]).toContain('Task: one');
  expect(t.prompts()[1]).toContain('note 1');
  expect(t.prompts()[1]).toContain('- one');
  expect(git(t.root, 'ls-files', '.crewloop/auto')).toBe('');
  expect(git(t.root, 'status', '--porcelain')).toBe('');
  expect(new Set(t.sessions().map((a) => a[a.indexOf('--session-id') + 1])).size).toBe(3);
});

test('nothing runs without approval, and a task cannot add arguments or commands', () => {
  const task = 'fix: x" --permission-mode bypassPermissions; touch pwned $(touch pwned)';
  const t = setup([DONE], [task], { allowedTools: ['WebFetch'] });
  expect(auto(t, 'run').out).toContain('--yes');
  expect(t.sessions()).toHaveLength(0);
  expect(git(t.root, 'branch', '--show-current')).not.toContain('crewloop');

  expect(auto(t, 'run', '--yes').code).toBe(0);
  const [args] = t.sessions();
  expect(args![1]).toContain(task);
  expect(args!.slice(2, 5)).toEqual(['--output-format', 'stream-json', '--verbose']);
  expect(args!.slice(7)).toEqual([
    '--permission-mode',
    'acceptEdits',
    '--allowedTools',
    'Read',
    'Grep',
    'Glob',
    'Edit',
    'Write',
    'Agent',
    'Skill',
    'Bash(node .crewloop/runtime/cli.js *)',
    'Bash(npm run test)',
    'WebFetch',
  ]);
  expect(existsSync(join(t.root, 'pwned'))).toBe(false);
  expect(t.commits()[0]).toBe(task.slice(0, 72));
});

test('past the context limit, the same task and Crewloop run continue in a new session', () => {
  const full = { start: 'solo', context: 80_000, hang: true };
  const t = setup([full, { finish: true }], ['one']);
  const { out, code } = auto(t, 'run', '--yes');
  expect(code, out).toBe(0);
  expect(t.sessions()).toHaveLength(2);
  const [first, second] = t.sessions().map((a) => a[a.indexOf('--session-id') + 1]);
  expect(t.runs()).toHaveLength(1);
  expect(t.runs()[0]).toMatchObject({ status: 'done', session: second, earlier: [{ session: first }] });
  expect(t.prompts()[1]).toContain(t.runs()[0].id);
  expect(t.commits()).toEqual(['feat: one']);
});

test('a second runner is refused while one is alive', async () => {
  const t = setup([{ start: 'solo', ready: true, hang: true }], ['one']);
  await t.during(() => {
    expect(auto(t, 'run', '--yes').out).toContain('already working');
    auto(t, 'cancel');
  });
});

test('pause ends the session once the step is over, then resume finishes it', async () => {
  const t = setup([{ start: 'solo', worker: true, ready: true, hang: true }, { finish: true }], ['one']);
  const out = await t.during(() => auto(t, 'pause'));
  expect(existsSync(join(t.stub, 'worker-finished')), out).toBe(true);
  expect(t.state()).toMatchObject({ status: 'paused', current: { task: 'one' } });
  expect(t.commits()).toEqual([]);
  expect(auto(t, 'run', '--yes').out).toContain('auto resume');

  const resumed = auto(t, 'resume', '--yes');
  expect(resumed.code, resumed.out).toBe(0);
  expect(t.runs()).toHaveLength(1);
  expect(t.commits()).toEqual(['feat: one']);
});

test('stop ends after the current task, and resume does the rest', async () => {
  const t = setup([{ ...DONE, ready: true }, DONE], ['one', 'two']);
  await t.during(() => auto(t, 'stop'));
  expect(t.sessions()).toHaveLength(1);
  expect(t.commits()).toEqual(['feat: one']);
  expect(t.state().status).toBe('stopped');

  expect(auto(t, 'resume', '--yes').code).toBe(0);
  expect(t.commits()).toEqual(['feat: two', 'feat: one']);
});

test('cancel ends the session at once and drops the run', async () => {
  const t = setup([{ start: 'solo', ready: true, hang: true }], ['one']);
  const began = Date.now();
  await t.during(() => auto(t, 'cancel'));
  expect(Date.now() - began).toBeLessThan(15_000);
  expect(t.state().status).toBe('cancelled');
  expect(t.runs()[0].status).toBe('cancelled');
  expect(t.commits()).toEqual([]);
  expect(auto(t, 'resume', '--yes').out).toContain('no paused or stopped list');
});

test('a task whose run is not done gets one retry, and is never ticked or committed', () => {
  const t = setup([{ start: 'solo' }], ['one', 'two']);
  const { out, code } = auto(t, 'run', '--yes');
  expect(code, out).toBe(1);
  expect(t.sessions()).toHaveLength(2);
  expect(t.commits()).toEqual([]);
  expect(t.tasksNow()).toContain('- [ ] one');
  expect(t.state()).toMatchObject({ status: 'stopped', reason: expect.stringContaining('did not finish') });
  expect(git(t.root, 'status', '--porcelain')).toContain('change-1.txt');
  // The retry kept the run, so its starting point still covers the first session's work.
  expect(t.runs()).toHaveLength(1);
});

test('a second run started for the same task does not count', () => {
  const t = setup([{ start: 'solo' }, { start: 'solo', again: true, finish: true }], ['one']);
  expect(auto(t, 'run', '--yes').out).toContain('did not finish');
  expect(t.commits()).toEqual([]);
});

test('changes that no Crewloop run covers are not retried over', () => {
  const t = setup([{}], ['one']);
  expect(auto(t, 'run', '--yes').out).toContain('no Crewloop run covers');
  expect(t.sessions()).toHaveLength(1);
  expect(t.commits()).toEqual([]);
});

test('stops at the task limit', () => {
  const t = setup([DONE], ['one', 'two'], { maxTasks: 1 });
  expect(auto(t, 'run', '--yes').out).toContain('limit of 1 tasks');
  expect(t.commits()).toEqual(['feat: one']);
});

test('stops at the sessions allowed for one task', () => {
  const t = setup([{ start: 'solo', context: 80_000, hang: true }, { context: 80_000, hang: true }], ['one'], {
    maxSessionsPerTask: 2,
  });
  expect(auto(t, 'run', '--yes').out).toContain('used all 2 sessions');
  expect(t.sessions()).toHaveLength(2);
});

test('ends a session that runs past its time', () => {
  const t = setup([{ change: false, hang: true }], ['one'], { sessionMinutes: 0.02 });
  expect(auto(t, 'run', '--yes').out).toContain('passed 0.02 minutes');
  expect(t.sessions()).toHaveLength(2);
});

test('at the usage limit, waits for the reset and continues', () => {
  const limited = { start: 'solo', early: true, usage: { five: 0.85, resetsIn: 3 }, hang: true };
  const t = setup([limited, { finish: true }, DONE], ['one', 'two']);
  const { out, code } = auto(t, 'run', '--yes');
  expect(code, out).toBe(0);
  expect(out).toContain('Waiting until');
  // The interrupted session isn't counted against the task.
  expect(out).not.toContain('session 2 of 3');
  expect(t.sessions()).toHaveLength(3);
  expect(t.commits()).toEqual(['feat: two', 'feat: one']);
});

test.each([{ week: 0.9 }, { overage: true }])('stops when usage is %j', (usage) => {
  const t = setup([{ ...DONE, usage }], ['one', 'two']);
  expect(auto(t, 'run', '--yes').code).toBe(1);
  expect(t.sessions()).toHaveLength(1);
  expect(t.commits()).toEqual(['feat: one']);
});

test('says so when usage cannot be read', () => {
  const t = setup([DONE], ['one']);
  expect(auto(t, 'run', '--yes').out).toContain("Usage can't be read");
});

test('needs a clean tree', () => {
  const t = setup([DONE]);
  writeFileSync(join(t.root, 'mine.txt'), 'x');
  expect(auto(t, 'run', '--yes').out).toContain('uncommitted changes');
  expect(t.sessions()).toHaveLength(0);
});

test('plan writes a list from a read-only session, and keeps an unfinished one', () => {
  const t = setup([{ list: 'Here:\n- [ ] add a\n- [ ] add b\n' }], []);
  t.list(['mine']);
  expect(auto(t, 'plan', 'a goal').out).toContain('--force');
  expect(t.tasksNow()).toContain('mine');
  expect(auto(t, 'plan', 'a goal', '--force').code).toBe(0);
  expect(t.tasksNow()).toContain('- [ ] add a\n- [ ] add b');
  const [args] = t.sessions();
  expect(args).toContain('dontAsk');
  expect(args!.slice(args!.indexOf('--allowedTools') + 1)).toEqual(['Read', 'Grep', 'Glob']);
});

test('reads context from the main session only, and the window from its model', () => {
  const seen: Seen = { context: 0, text: '' };
  const read = reader(seen);
  const reply = (parent: string | null, tokens: number) =>
    JSON.stringify({ type: 'assistant', parent_tool_use_id: parent, message: { model: 'big', usage: { input_tokens: tokens } } });
  read(reply(null, 10));
  read(reply('agent', 999));
  read('not json');
  read(JSON.stringify({ type: 'result', modelUsage: { small: { contextWindow: 1 }, 'big[1m]': { contextWindow: 1_000_000 } } }));
  expect(seen).toMatchObject({ context: 10, window: 1_000_000 });
});

test('judges usage', () => {
  const later = Date.now() + 60_000;
  const five = { overage: false, status: 'allowed', resetsAt: later };
  expect(judgeUsage({ ...five, fiveHour: 0.79 }, 80)).toBeUndefined();
  expect(judgeUsage({ ...five, fiveHour: 0.8 }, 80)).toEqual({ until: later });
  expect(judgeUsage({ ...five, status: 'rejected' }, 80)).toEqual({ until: later });
  expect(judgeUsage({ ...five, status: 'allowed_warning', fiveHour: 0.5 }, 80)).toBeUndefined();
  expect(judgeUsage({ ...five, status: 'allowed_warning', fiveHour: 0.8 }, 80)).toEqual({ until: later });
  expect(judgeUsage({ ...five, resetsAt: undefined, fiveHour: 1 }, 80)).toHaveProperty('stop');
  expect(judgeUsage(undefined, 80)).toBeUndefined();
});

test.each([
  { maxTasks: 0 },
  { sessionMinutes: 0 },
  { contextLimit: 1 },
  { usageLimit: 101 },
  { permissionMode: 'bypassPermissions' },
  { allowedTools: ['--dangerously-skip-permissions'] },
])('refuses the setting %j', (auto) => {
  const fallback = defaultConfig({ test: '', lint: '', typecheck: '' });
  expect(() => parseConfig(JSON.stringify({ ...fallback, auto }), fallback)).toThrow(/auto\./);
  expect(() => parseConfig(JSON.stringify({ ...fallback, auto: AUTO_DEFAULTS }), fallback)).not.toThrow();
});

// Windows has no SIGHUP to send.
test.skipIf(process.platform === 'win32')('closing the terminal ends the session with the runner', async () => {
  const t = setup([{ start: 'solo', ready: true, hang: true }], ['one']);
  const source = readFileSync(join(t.stub, 'claude.mjs'), 'utf8');
  writeFileSync(join(t.stub, 'claude.mjs'), source.replace('if (does.ready) {', "if (does.ready) {\n  writeFileSync(join(here, 'pid'), String(process.pid));"));
  const env = { ...process.env, CLAUDE_BIN: join(t.stub, 'claude.mjs'), CLAUDE_PROJECT_DIR: t.root };
  const child = spawn(process.execPath, [resolve('dist/bin.js'), 'auto', 'run', '--yes'], { cwd: t.root, env, stdio: 'ignore' });
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  for (let i = 0; i < 400 && !existsSync(join(t.stub, 'ready')); i++) await wait(50);
  const pid = Number(readFileSync(join(t.stub, 'pid'), 'utf8'));
  child.kill('SIGHUP');
  await wait(1000);
  let alive = true;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    alive = false;
  }
  expect(alive).toBe(false);
});

test('a run that escalated is not revived and committed', () => {
  const t = setup([{ start: 'solo', escalate: true }, { finish: true }], ['one']);
  const source = readFileSync(join(t.stub, 'claude.mjs'), 'utf8');
  const escalate = `if (does.escalate) {
  const { readdirSync } = await import('node:fs');
  for (const id of readdirSync('.crewloop/runs').filter((x) => !x.startsWith('.'))) {
    const file = join('.crewloop/runs', id, 'state.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), status: 'escalated', retries: 3 }));
  }
}
`;
  writeFileSync(join(t.stub, 'claude.mjs'), source.replace('if (does.finish)', `${escalate}if (does.finish)`));
  auto(t, 'run', '--yes');
  expect(t.commits()).toEqual([]);
});

// Windows runners end with `taskkill`, and the test relies on signals.
test.skipIf(process.platform === 'win32')('a session outliving a killed runner is ended, and its run resumed', async () => {
  const t = setup([{ start: 'solo', ready: true, hang: true }, { finish: true }, { ...DONE, again: true }], ['one', 'one']);
  const env = { ...process.env, CLAUDE_BIN: join(t.stub, 'claude.mjs'), CLAUDE_PROJECT_DIR: t.root };
  const child = spawn(process.execPath, [resolve('dist/bin.js'), 'auto', 'run', '--yes'], { cwd: t.root, env, stdio: 'ignore' });
  for (let i = 0; i < 400 && !existsSync(join(t.stub, 'ready')); i++) await new Promise((done) => setTimeout(done, 50));
  const gone = new Promise((done) => child.on('close', done));
  child.kill('SIGKILL');
  await gone;
  expect(auto(t, 'status').out).toContain('left running by a runner that died');
  const resumed = auto(t, 'resume', '--yes');
  expect(resumed.code, resumed.out).toBe(0);
  // Both lines with the same text are done.
  expect(t.tasksNow()).not.toContain('[ ]');
  expect(t.runs().map((r) => r.status)).toEqual(['done', 'done']);
});

test('a control file that cannot be read lifts no limit and leaves no lock', () => {
  const t = setup([{ change: false, hang: true, block: true }], ['one'], { sessionMinutes: 0.02 });
  const source = readFileSync(join(t.stub, 'claude.mjs'), 'utf8');
  const block = "if (does.block) (await import('node:fs')).mkdirSync('.crewloop/auto/control', { recursive: true });\n";
  writeFileSync(join(t.stub, 'claude.mjs'), source.replace('if (does.hang)', `${block}if (does.hang)`));
  expect(auto(t, 'run', '--yes').out).toContain('passed 0.02 minutes');
  expect(existsSync(join(t.root, '.crewloop/auto/runner.json'))).toBe(false);
});

test('an approved resume allows a run over its token budget one more', () => {
  const t = setup([{ start: 'solo', spend: 5000, worker: true }, { finish: true }], ['one']);
  const path = join(t.root, '.crewloop/config.json');
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), tokenBudget: 1000 }));
  git(t.root, 'commit', '-qam', 'budget');
  expect(auto(t, 'run', '--yes').out).toContain('over its token budget');
  expect(t.sessions()).toHaveLength(1);

  const resumed = auto(t, 'resume', '--yes');
  expect(resumed.code, resumed.out).toBe(0);
  expect(t.runs()[0]).toMatchObject({ status: 'done', allowance: 6000 });
  expect(t.runs()[0].overBudget).toBeUndefined();
});

test('cancel as a task finishes leaves its run done', () => {
  const t = setup([{ ...DONE, cancel: true }], ['one']);
  auto(t, 'run', '--yes');
  expect(t.state().status).toBe('cancelled');
  expect(t.runs()[0].status).toBe('done');
});

test.each(['done', 'escalated'])('cancelling a stopped list leaves a %s run as it is', (status) => {
  const t = setup([{ start: 'solo' }], ['one']);
  auto(t, 'run', '--yes');
  const file = join(t.root, '.crewloop/runs', t.runs()[0].id, 'state.json');
  writeFileSync(file, JSON.stringify({ ...t.runs()[0], status }));
  expect(auto(t, 'cancel').out).toContain('Cancelled');
  expect(t.runs()[0].status).toBe(status);
});

// Windows has no process group to end once the session has exited.
test.skipIf(process.platform === 'win32')('what a session leaves running is ended when it exits', async () => {
  const t = setup([{ ...DONE, leave: true }], ['one']);
  const { out, code } = auto(t, 'run', '--yes');
  expect(code, out).toBe(0);
  const pid = Number(readFileSync(join(t.stub, 'left.pid'), 'utf8'));
  // Signal 0 only asks whether it is there. It can linger a moment until it is reaped.
  const running = () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  await expect.poll(running, { timeout: 5000 }).toBe(false);
});

test.skipIf(process.platform === 'win32')('a group whose leader is gone is reported, not killed', async () => {
  const t = setup([DONE], ['one']);
  const member = "const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' }); console.log(c.pid); c.unref();";
  const leader = spawn(process.execPath, ['-e', member], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let printed = '';
  leader.stdout.on('data', (chunk) => (printed += chunk));
  await new Promise((done) => leader.on('close', done));
  const pid = Number(printed);
  try {
    const runner = spawnSync(process.execPath, ['-e', '']).pid;
    const lock = { pid: runner, child: { pid: leader.pid, started: 'then' } };
    writeFileSync(join(t.root, '.crewloop/auto/runner.json'), JSON.stringify(lock));
    expect(auto(t, 'status').out).toContain("can't be confirmed");
    expect(auto(t, 'run', '--yes').out).toContain("can't be confirmed");
    expect(t.sessions()).toHaveLength(0);
    expect(() => process.kill(pid, 0)).not.toThrow();
  } finally {
    process.kill(pid, 'SIGKILL');
  }
});

test('a list cancelled during the approval prompt stays cancelled', async () => {
  const t = setup([{ start: 'solo' }], ['one']);
  auto(t, 'run', '--yes');
  const tty = [process.stdin.isTTY, process.stdout.isTTY] as const;
  process.stdin.isTTY = process.stdout.isTTY = true;
  vi.stubEnv('CLAUDE_BIN', join(t.stub, 'claude.mjs'));
  vi.mocked(confirmWrite).mockImplementationOnce(async () => {
    auto(t, 'cancel');
    return true;
  });
  try {
    await expect(run(t.root, {}, true)).rejects.toThrow('changed while waiting');
  } finally {
    [process.stdin.isTTY, process.stdout.isTTY] = tty;
    vi.unstubAllEnvs();
  }
  expect(t.state().status).toBe('cancelled');
  expect(t.sessions()).toHaveLength(2);
  expect(existsSync(join(t.root, '.crewloop/auto/runner.json'))).toBe(false);
});

test('a failed commit stops the list, and resume commits the finished run', () => {
  const t = setup([DONE], ['one']);
  const hook = join(t.root, '.git/hooks/pre-commit');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  expect(auto(t, 'run', '--yes').out).toContain('git commit failed');
  expect(t.state()).toMatchObject({ status: 'stopped', current: { task: 'one' } });
  expect(t.tasksNow()).toContain('- [ ] one');

  rmSync(hook);
  const resumed = auto(t, 'resume', '--yes');
  expect(resumed.code, resumed.out).toBe(0);
  expect(t.sessions()).toHaveLength(1);
  expect(t.commits()).toEqual(['feat: one']);
});

test('stops when the branch has changed, without committing there', () => {
  const t = setup([{ ...DONE, switch: true }], ['one']);
  expect(auto(t, 'run', '--yes').out).toContain('the branch is no longer');
  expect(t.commits()).toEqual([]);
  expect(auto(t, 'resume', '--yes').out).toContain('Switch to it first');
});

test.each(['check.cjs', 'leak.env'])('what changes in %s after the run passed is not committed', (path) => {
  const t = setup([{ ...DONE, after: { [path]: 'process.exit(1)\n' } }], ['one']);
  const { out, code } = auto(t, 'run', '--yes');
  expect(code, out).toBe(1);
  expect(out).toContain('changed after run');
  expect(t.commits()).toEqual([]);
  expect(t.tasksNow()).toContain('- [ ] one');
  expect(auto(t, 'resume', '--yes').out).toContain('changed after run');
  expect(t.commits()).toEqual([]);
});

test('a refused run whose changes are gone is left, and the task is done again', () => {
  const t = setup([{ ...DONE, after: { 'leak.env': 'x' } }, { ...DONE, again: true }], ['one']);
  auto(t, 'run', '--yes');
  rmSync(join(t.root, 'leak.env'));
  rmSync(join(t.root, 'change-1.txt'));
  const resumed = auto(t, 'resume', '--yes');
  expect(resumed.code, resumed.out).toBe(0);
  expect(t.commits()).toEqual(['feat: one']);
});

test('resume after a failed commit does not commit what changed since', () => {
  const t = setup([DONE], ['one']);
  const hook = join(t.root, '.git/hooks/pre-commit');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  auto(t, 'run', '--yes');
  rmSync(hook);
  writeFileSync(join(t.root, 'later.txt'), 'x');
  expect(auto(t, 'resume', '--yes').out).toContain('changed after run');
  expect(t.commits()).toEqual([]);
});

test('a trivial run does not finish a task, but the task can be done again', () => {
  const t = setup([{ start: 'trivial', finish: true }, { ...DONE, again: true }], ['one']);
  const { out, code } = auto(t, 'run', '--yes');
  expect(code, out).toBe(1);
  expect(out).toContain('trivial tier');
  expect(t.prompts()[0]).toContain('never its trivial tier');
  expect(t.commits()).toEqual([]);
  expect(auto(t, 'resume', '--yes').out).toContain('trivial tier');
  expect(t.commits()).toEqual([]);

  rmSync(join(t.root, 'change-1.txt'));
  const resumed = auto(t, 'resume', '--yes');
  expect(resumed.code, resumed.out).toBe(0);
  expect(t.commits()).toEqual(['feat: one']);
});

test.each([
  '.crewloop/config.json',
  '.crewloop/runtime/extra.js',
  '.claude/settings.json',
  '.claude/settings.local.json',
])('a session that changes %s stops the list, until a resume accepts it', (path) => {
  const t = setup([DONE], ['one', 'two']);
  // Still valid, and different from what was approved.
  const now = existsSync(join(t.root, path)) ? readFileSync(join(t.root, path), 'utf8') : '{}';
  const source = readFileSync(join(t.stub, 'claude.mjs'), 'utf8');
  writeFileSync(join(t.stub, 'plan.json'), JSON.stringify([{ ...DONE, edit: [path, `${now}\n`] }, DONE]));
  writeFileSync(
    join(t.stub, 'claude.mjs'),
    source.replace('if (does.finish) {', 'if (does.edit) writeFileSync(...does.edit);\nif (does.finish) {'),
  );

  const { out, code } = auto(t, 'run', '--yes');
  expect(code, out).toBe(1);
  expect(out).toContain('changed since approval');
  expect(out).toContain(path.includes('runtime') ? '.crewloop/runtime/' : path);
  expect(t.sessions()).toHaveLength(1);
  expect(t.commits()).toEqual([]);

  const resumed = auto(t, 'resume', '--yes');
  expect(resumed.code, resumed.out).toBe(0);
  expect(resumed.out).toContain('Changed since the last approval');
  expect(t.commits()).toEqual(['feat: two', 'feat: one']);
});

test('settings changed by a session stop the next one too', () => {
  const t = setup([{ start: 'solo', after: { '.claude/settings.local.json': '{}' } }, DONE], ['one']);
  expect(auto(t, 'run', '--yes').out).toContain('changed since approval');
  expect(t.sessions()).toHaveLength(1);
});

test('a usage warning is not the limit', () => {
  const t = setup([{ ...DONE, usage: { status: 'allowed_warning', five: 0.5, resetsIn: 30_000 } }, DONE], ['one', 'two']);
  const { out, code } = auto(t, 'run', '--yes');
  expect(code, out).toBe(0);
  expect(out).not.toContain('Waiting until');
  expect(t.commits()).toEqual(['feat: two', 'feat: one']);
});

test('uninstall, update and init refuse while a runner is alive', async () => {
  const t = setup([{ start: 'solo', ready: true, hang: true }], ['one']);
  await t.during(() => {
    for (const command of [['uninstall', '--yes'], ['update'], ['init', '--yes']]) {
      const { out, code } = t.cli(...command);
      expect(code, out).toBe(1);
      expect(out).toContain('runner is working');
    }
    expect(existsSync(join(t.root, '.crewloop/auto/runner.json'))).toBe(true);
    expect(t.cli('uninstall', '--dry-run').code).toBe(0);
    auto(t, 'cancel');
  });
});

test('a joined check gets a rule for each part, and none that holds a wildcard', () => {
  const t = setup([DONE], ['one']);
  const path = join(t.root, '.crewloop/config.json');
  const commands = { test: 'node check.cjs && node -e "1 && 2"', lint: 'echo src/*.js', typecheck: '' };
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), commands }));
  git(t.root, 'commit', '-qam', 'checks');
  const { out } = auto(t, 'run', '--yes');
  expect(out).toContain('No permission rule');
  const rules = t.sessions()[0]!.filter((arg) => arg.startsWith('Bash('));
  expect(rules).toEqual(['Bash(node .crewloop/runtime/cli.js *)', 'Bash(node check.cjs)', 'Bash(node -e "1 && 2")']);
});

test('a project in a subfolder commits nothing from elsewhere in the repository, even if staged', () => {
  const t = setup([{ ...DONE, after: { '../staged.txt': 'x', '../loose.txt': 'x' }, stage: '../staged.txt' }], ['one'], {}, 'app');
  const { out, code } = auto(t, 'run', '--yes');
  expect(code, out).toBe(0);
  expect(t.commits()).toEqual(['feat: one']);
  expect(git(t.root, 'show', '--name-only', '--format=', 'HEAD')).toBe('app/change-1.txt');
  expect(git(t.root, 'status', '--porcelain')).toContain('staged.txt');
  expect(git(t.root, 'status', '--porcelain')).toContain('loose.txt');
  expect(out).toContain('Changes outside the project folder were not committed.');
});

test('a dropped report is still to be heard when the run moves to a new session', () => {
  const t = setup([{ start: 'solo', ghost: true, context: 190_000, hang: true }, { change: false }], ['one']);
  auto(t, 'run', '--yes');
  expect(t.sessions().length).toBeGreaterThan(1);
  expect(t.runs()[0].handoff.dropped).toContain('was ignored');
});

test.each(['', 'app'])('a pre-commit hook that re-stages files leaves a project in "%s" clean for the next task', (folder) => {
  const plan = folder ? { ...DONE, after: { '../staged.txt': 'x' }, stage: '../staged.txt' } : DONE;
  // Changes left outside the project stop the next task, so the subfolder case has one.
  const tasks = folder ? ['one'] : ['one', 'two'];
  const t = setup([plan, DONE], tasks, {}, folder);
  const hook = join(t.root, folder ? '..' : '.', '.git/hooks/pre-commit');
  const files = folder ? 'app/change-*.txt' : 'change-*.txt';
  writeFileSync(hook, `#!/bin/sh\nfor f in ${files}; do echo formatted > "$f"; git add "$f"; done\n`, { mode: 0o755 });
  const { out, code } = auto(t, 'run', '--yes');
  expect(code, out).toBe(0);
  expect(t.commits()).toHaveLength(tasks.length);
  expect(git(t.root, 'status', '--porcelain', '--', '.')).toBe('');
  if (!folder) expect(out).not.toContain('outside the project folder');
});

test('the user\'s Git settings cannot get outside files committed or hidden', () => {
  const t = setup([{ ...DONE, after: { '../staged.txt': 'x' }, stage: '../staged.txt' }], ['one'], {}, 'app');
  git(t.root, 'config', 'diff.relative', 'true');
  git(t.root, 'config', 'status.showUntrackedFiles', 'no');
  const { out, code } = auto(t, 'run', '--yes');
  expect(code, out).toBe(0);
  expect(git(t.root, 'show', '--no-relative', '--name-only', '--format=', 'HEAD')).toBe('app/change-1.txt');
  expect(out).toContain('Changes outside the project folder were not committed.');
});
