// Drives the installed scripts the way Claude Code would, without any model.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';
import { fingerprint, notStarted, runChecks, runGate, startingPoint, writeDiff } from '../src/runtime/checks.js';
import { project } from './helpers.js';

const GOOD = 'export const value = 1;\n';
const SESSION = 'session-1';
afterEach(() => vi.unstubAllEnvs());

const passing = { verdict: 'pass', failures: [] };
const ratings = (n: number) => ({ criteria: n, correctness: n, quality: n, security: n, unmet: [], critical: [], fixes: [] });

function setup() {
  // The check fails while the code says BUG.
  const check = "process.exit(require('fs').readFileSync('code.js','utf8').includes('BUG') ? 1 : 0)";
  const root = project({ 'code.js': GOOD, 'check.cjs': check, 'package.json': '{"scripts":{"test":"node check.cjs"}}' });
  const run = (args: string[], input = '') =>
    spawnSync(process.execPath, args, {
      cwd: root,
      encoding: 'utf8',
      input,
      env: { ...process.env, CLAUDE_PROJECT_DIR: root, CLAUDE_CODE_SESSION_ID: SESSION },
    });
  run([resolve('dist/bin.js'), 'init', '--yes']);
  git(root, 'init', '-q');
  commit(root);

  const cli = (...args: string[]) => run(['.crewloop/runtime/cli.js', ...args]).stdout;
  const hook = (event: object) => {
    const out = run(['.crewloop/runtime/hook.js'], JSON.stringify({ session_id: SESSION, cwd: root, ...event })).stdout;
    return out ? JSON.parse(out) : undefined;
  };
  // Claude Code starts an agent before it reports. A test that started it itself keeps that record.
  const launched = (name: string, id: string) => {
    let started: { tree?: string } | undefined;
    try {
      started = state().started?.[id];
    } catch {
      return;
    }
    if (started?.tree === undefined) hook({ hook_event_name: 'SubagentStart', agent_type: `crewloop-${name}`, agent_id: id });
  };
  const agent = (name: string, report: unknown, id = name) => {
    launched(name, id);
    return hook({
      hook_event_name: 'SubagentStop',
      agent_type: `crewloop-${name}`,
      agent_id: id,
      last_assistant_message: typeof report === 'string' ? report : '```json\n' + JSON.stringify(report) + '\n```',
    });
  };
  const launch = (name: string, model?: string) =>
    hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: `crewloop-${name}`, model } })
      ?.hookSpecificOutput.permissionDecisionReason as string | undefined;
  const stop = (extra: object = {}) => hook({ hook_event_name: 'Stop', ...extra });
  const state = () => {
    const [id] = readdirSync(join(root, '.crewloop/runs')).filter((n) => !n.startsWith('.')).sort().reverse();
    return JSON.parse(readFileSync(join(root, '.crewloop/runs', id!, 'state.json'), 'utf8'));
  };
  const work = (code = GOOD) => {
    writeFileSync(join(root, 'code.js'), code);
    agent('worker', 'STATUS: done');
  };
  const diff = () => readFileSync(join(root, '.crewloop/runs', state().id, 'changes.diff'), 'utf8');
  return { root, cli, hook, agent, launch, stop, state, work, diff };
}

function git(cwd: string, ...args: string[]) {
  return spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).stdout;
}

function commit(root: string) {
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'x');
}

test('a clean run passes every stage and is scored by code', () => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  t.work('export const value = 2;\n');
  expect(t.cli('gate')).toContain('Gate passed: test');
  t.agent('tester', passing);
  t.agent('evaluator', { ...ratings(90), security: 50 });
  expect(t.cli('finish')).toContain('Run complete: full tier, 0 retries, score 84');
  expect(t.stop()).toBeUndefined();
});

test('blocks skipped stages and stages taken out of order', () => {
  const t = setup();
  expect(t.launch('worker')).toContain('No Crewloop run is open');
  t.cli('start', 'full', 'demo');
  expect(t.launch('tester')).toContain('Too early');
  t.work('export const value = 2;\n');
  expect(t.launch('evaluator')).toContain('Too early');
  expect(t.cli('finish')).toContain('gate');
  expect(t.stop().reason).toContain('missing: gate, test, evaluate');
  expect(t.state().status).toBe('active');
});

test('a code change after a stage passed makes it run again', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  t.work('export const value = 2;\n');
  t.cli('gate');
  t.agent('tester', passing);
  writeFileSync(join(t.root, 'code.js'), 'export const value = 3;\n');
  expect(t.cli('finish')).toContain('Run:');
  expect(t.state().status).toBe('active');
});

test('work committed during a run stays in the diff', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  writeFileSync(join(t.root, 'added.js'), 'export const added = 1;\n');
  t.work('export const value = 2;\n');
  commit(t.root);
  t.cli('gate');
  expect(t.diff()).toContain('+export const value = 2;');
  expect(t.diff()).toContain('+export const added = 1;');
});

test('committing checked work keeps its stages passed, editing it does not', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  writeFileSync(join(t.root, 'added.js'), 'new\n');
  rmSync(join(t.root, 'check.cjs'));
  writeFileSync(join(t.root, 'package.json'), '{"scripts":{"test":"node -v"}}');
  t.work('export const value = 2;\n');
  t.cli('gate');
  t.agent('tester', passing);
  commit(t.root);
  expect(t.cli('status')).not.toContain('Run:');
  expect(t.stop().reason).not.toContain('missing');

  writeFileSync(join(t.root, 'added.js'), 'edited\n');
  expect(t.stop().reason).toContain('missing: gate, test');
});

test('committing a file replaced by a directory does not change the fingerprint', () => {
  const root = project({ a: 'file\n' });
  git(root, 'init', '-q');
  commit(root);
  const base = startingPoint(root);
  const before = fingerprint(root, base);
  rmSync(join(root, 'a'));
  mkdirSync(join(root, 'a'));
  writeFileSync(join(root, 'a/n'), 'inside\n');
  const replaced = fingerprint(root, base);
  expect(replaced).not.toBe(before);
  commit(root);
  expect(fingerprint(root, base)).toBe(replaced);
});

test('committing a nested repository does not change the fingerprint', () => {
  const root = project({ 'code.js': GOOD });
  git(root, 'init', '-q');
  commit(root);
  const base = startingPoint(root);
  const nested = join(root, 'm');
  mkdirSync(nested);
  writeFileSync(join(nested, 'n'), 'inside\n');
  git(nested, 'init', '-q');
  commit(nested);
  const added = fingerprint(root, base);
  commit(root);
  expect(fingerprint(root, base)).toBe(added);
  writeFileSync(join(nested, 'n'), 'edited\n');
  expect(fingerprint(root, base)).not.toBe(added);
});

test('a nested repository counts even when Git is set to ignore submodules', () => {
  const root = project({ 'code.js': GOOD });
  git(root, 'init', '-q');
  git(root, 'config', 'diff.ignoreSubmodules', 'all');
  commit(root);
  const base = startingPoint(root);
  const nested = join(root, 'm');
  mkdirSync(nested);
  writeFileSync(join(nested, 'n'), 'inside\n');
  git(nested, 'init', '-q');
  commit(nested);
  const added = fingerprint(root, base);
  commit(root);
  expect(fingerprint(root, base)).toBe(added);
  const target = join(project({}), 'changes.diff');
  writeDiff(root, target, base);
  expect(readFileSync(target, 'utf8')).toContain('+Subproject commit');
});

test('compares a subfolder project in a repository that had no commits', () => {
  const repo = project({ 'app/code.js': GOOD });
  const root = join(repo, 'app');
  git(repo, 'init', '-q');
  const empty = fingerprint(root);
  const base = startingPoint(root);
  const before = fingerprint(root, base);
  expect(before).toBe(empty);

  commit(repo);
  expect(fingerprint(root, base)).toBe(before);
  const target = join(repo, 'changes.diff');
  writeDiff(root, target, base);
  expect(readFileSync(target, 'utf8')).toContain('+export const value = 1;');

  writeFileSync(join(root, 'code.js'), 'export const value = 2;\n');
  expect(fingerprint(root, base)).not.toBe(before);
  // A starting commit that is gone falls back to HEAD.
  expect(fingerprint(root, '0'.repeat(40))).toBe(fingerprint(root));
});

test('has no starting point or fingerprint outside Git', () => {
  const root = project({ 'code.js': GOOD });
  expect(startingPoint(root)).toBeUndefined();
  expect(fingerprint(root)).toBe('');
});

test('a gate failure goes back with its output, counted once', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  t.work('BUG\n');
  expect(t.cli('gate')).toMatch(/test failed[\s\S]*Resume the same worker/);
  t.cli('gate');
  expect(t.state().retries).toBe(1);
  t.work('export const value = 2;\n');
  expect(t.cli('gate')).toContain('Gate passed');
});

test('a tester failure and a low score go back to the worker', () => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  t.work();
  t.cli('gate');
  t.agent('tester', { verdict: 'fail', failures: [{ where: 'code.js:1', problem: 'wrong value' }] });
  expect(t.cli('status')).toContain('code.js:1 | wrong value');

  t.work();
  t.cli('gate');
  t.agent('tester', passing);
  t.agent('evaluator', { ...ratings(70), fixes: ['name it better'] });
  expect(t.cli('status')).toContain('name it better');
  expect(t.state()).toMatchObject({ retries: 2, score: 70 });
});

test('a high score still fails with a critical issue', () => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  t.work();
  t.cli('gate');
  t.agent('tester', passing);
  t.agent('evaluator', { ...ratings(100), critical: ['code.js:1 leaks a key'] });
  expect(t.state().passed.evaluate).toBeUndefined();
});

test('the last retry needs the stronger model, then the user takes over', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  for (let i = 0; i < 3; i++) {
    t.work(`BUG ${i}\n`);
    t.cli('gate');
  }
  expect(t.launch('worker')).toContain('model "opus"');
  expect(t.launch('worker', 'opus')).toBeUndefined();
  t.work('BUG again\n');
  expect(t.cli('gate')).toContain('Out of retries');
  expect(t.state().status).toBe('escalated');
  expect(t.stop()).toBeUndefined();
});

test('rejects a malformed report every time, but only twice', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  expect(t.agent('worker', 'all good').decision).toBe('block');
  expect(t.agent('worker', 'all good').decision).toBe('block');
  expect(t.agent('worker', 'all good')).toBeUndefined();
  expect(t.state().passed.build).toBeUndefined();
});

test("reads auto mode's report from the handback call", () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  const id = 'abc';
  t.hook({ hook_event_name: 'PreToolUse', tool_name: 'SubagentHandback', agent_type: 'crewloop-worker', agent_id: id, tool_input: { message: 'STATUS: done' } });
  expect(t.agent('worker', 'Sent my report.', id)).toBeUndefined();
  expect(t.state().passed.build).toBeDefined();
});

test('never traps the user', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  expect(t.stop({ background_tasks: [{ status: 'running', agent_type: 'crewloop-worker' }] })).toBeUndefined();
  expect(t.stop({ session_id: 'another chat' })).toBeUndefined();

  for (let i = 0; i < 3; i++) expect(t.stop().decision).toBe('block');
  expect(t.stop().systemMessage).toContain('paused');
  expect(t.stop()).toBeUndefined();

  t.cli('resume');
  t.cli('cancel');
  expect(t.stop()).toBeUndefined();
  writeFileSync(join(t.root, '.crewloop/config.json'), '{');
  expect(t.stop()).toBeUndefined();
});

test('leaves the Git index as the user had it', () => {
  const t = setup();
  writeFileSync(join(t.root, 'mine.js'), 'staged\n');
  spawnSync('git', ['add', 'mine.js'], { cwd: t.root });
  const staged = () => spawnSync('git', ['diff', '--cached', '--name-only'], { cwd: t.root, encoding: 'utf8' }).stdout;
  t.cli('start', 'small', 'demo');
  t.work('export const value = 2;\n');
  t.cli('gate');
  expect(staged()).toBe('mine.js\n');
});

test('a lesson from one run is given to a later, related run', () => {
  const t = setup();
  const contract = (text: string) => {
    const [id] = readdirSync(join(t.root, '.crewloop/runs')).filter((n) => !n.startsWith('.')).sort().reverse();
    writeFileSync(join(t.root, '.crewloop/runs', id!, 'contract.md'), text);
  };
  const lessonsFor = () =>
    t.hook({ hook_event_name: 'SubagentStart', agent_type: 'crewloop-worker', agent_id: 'w' })?.hookSpecificOutput
      .additionalContext as string | undefined;

  t.cli('start', 'small', 'first');
  t.cli('prove', '--skip', 'not under test');
  t.work('BUG\n');
  t.cli('gate');
  writeFileSync(join(t.root, 'code.js'), GOOD);
  t.agent('worker', 'STATUS: done\nLESSON: [invoice] Round invoice totals after adding tax');
  t.cli('gate');
  t.agent('tester', passing);
  expect(t.cli('finish')).toContain('Recorded in learning.md');

  t.cli('start', 'small', 'second');
  contract('Goal: show the invoice total');
  expect(lessonsFor()).toContain('Round invoice totals after adding tax');
  contract('Goal: change the logo');
  expect(lessonsFor()).toBeUndefined();
});

test('keeps no lesson from a run that passed first time', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  writeFileSync(join(t.root, 'code.js'), 'export const value = 2;\n');
  t.agent('worker', 'STATUS: done\nLESSON: [x] guessed advice');
  t.cli('gate');
  t.agent('tester', passing);
  t.cli('finish');
  expect(readFileSync(join(t.root, 'learning.md'), 'utf8')).not.toContain('guessed advice');
});

test("keeps only the last lesson a run learned about one area", () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  t.cli('prove', '--skip', 'not under test');
  for (const [i, lesson] of ['first try', 'what really works'].entries()) {
    t.work(`BUG ${i}\n`);
    t.cli('gate');
    writeFileSync(join(t.root, 'code.js'), `export const value = ${i + 2};\n`);
    t.agent('worker', `STATUS: done\nLESSON: [money] ${lesson}`);
  }
  t.cli('gate');
  t.agent('tester', passing);
  t.cli('finish');
  const lessons = readFileSync(join(t.root, 'learning.md'), 'utf8');
  expect(lessons).toContain('what really works');
  expect(lessons).not.toContain('first try');
});

test('status reports the last run when none is open', () => {
  const t = setup();
  const none = 'No open run. Start one with:';
  expect(t.cli('status').startsWith(none)).toBe(true);
  t.cli('start', 'full', 'demo');
  const { id } = t.state();
  t.work('export const value = 2;\n');
  t.cli('gate');
  t.agent('tester', passing);
  t.agent('evaluator', ratings(90));
  t.cli('finish');
  expect(t.cli('status')).toContain(`${id}: done, retries 0, score 90\n${none}`);
  t.cli('start', 'small', 'next');
  t.cli('cancel');
  expect(t.cli('status')).toMatch(new RegExp(`-next: cancelled, retries 0\n${none}`));
});

test('custom checks run after the built-in ones, in config order, and can fail the gate', () => {
  const t = setup();
  const path = join(t.root, '.crewloop/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  // Written out of order: the built-in checks still run first.
  const commands = { build: 'node check.cjs', off: '', e2e: 'node -e "process.exit(1)"', lint: 'node check.cjs', typecheck: 'node check.cjs', test: config.commands.test };
  t.cli('start', 'small', 'demo');
  writeFileSync(path, JSON.stringify({ ...config, commands }));
  t.work('export const value = 2;\n');
  expect(t.cli('gate')).toContain('e2e failed');
  expect(t.state().passed.gate).toBeUndefined();

  writeFileSync(path, JSON.stringify({ ...config, commands: { ...commands, e2e: 'node check.cjs' } }));
  expect(t.cli('gate')).toContain('Gate passed: typecheck, lint, test, build, e2e.');
});

test('the checks of one gate run share a time budget', () => {
  // Each would fit in the budget alone, but not both.
  const slow = 'node -e "setTimeout(() => {}, 1500)"';
  const { failure, ran } = runGate(project(), { test: slow, build: slow }, 2500);
  expect(ran).toEqual(['test', 'build']);
  expect(failure).toContain('build failed');
});

test('a check that outlives its budget fails even if it then exits 0', () => {
  const root = project({ 'trap.cjs': "process.on('SIGTERM', () => process.exit(0));\nsetTimeout(() => {}, 3000);\n" });
  const { failure } = runGate(root, { test: 'node trap.cjs' }, 1000);
  expect(failure).toContain('ETIMEDOUT');
});

test('a check that ignores SIGTERM is still stopped at the budget, with or without a shell in between', () => {
  const root = project({ 'stubborn.cjs': "process.on('SIGTERM', () => {});\nsetTimeout(() => {}, 6000);\n" });
  // The second command keeps the shell alive as the parent of the script.
  for (const command of ['node stubborn.cjs', 'node stubborn.cjs && node -v']) {
    const started = Date.now();
    expect(runGate(root, { test: command }, 1000).failure).toContain('ETIMEDOUT');
    expect(Date.now() - started).toBeLessThan(4000);
  }
}, 20_000);

/** Gives the project two more checks, each failing while its file says BUG. */
function twoChecks(root: string) {
  const path = join(root, '.crewloop/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  const check = (file: string) => `node -e "process.exit(require('fs').readFileSync('${file}','utf8').includes('BUG')?1:0)"`;
  writeFileSync(path, JSON.stringify({ ...config, commands: { test: config.commands.test, build: check('build.txt') } }));
  writeFileSync(join(root, 'build.txt'), 'ok\n');
}

test('a project with an already failing check can start and finish a run', () => {
  const t = setup();
  writeFileSync(join(t.root, 'code.js'), 'BUG\n');
  commit(t.root);
  expect(t.cli('start', 'small', 'demo')).toContain('Already failing before this run: test.');
  const log = `.crewloop/runs/${t.state().id}/baseline.log`;
  expect(readFileSync(join(t.root, log), 'utf8')).toContain('test failed (npm run test)');
  t.work('BUG still\n');
  expect(t.cli('gate')).toContain('Still failing, as before this run: test.');
  expect(t.diff().startsWith('Still failing since before this run: test.')).toBe(true);
  expect(t.diff()).toContain(log);
  t.agent('tester', passing);
  const done = t.cli('finish');
  expect(done).toContain("it isn't fixed");
  expect(done).toContain('No proof of the fix: the test check was failing before this run and still is.');
  expect(done).toContain('Run complete: small tier, 0 retries');
});

test('a check broken during the run fails the gate, even after an excused one', () => {
  const t = setup();
  twoChecks(t.root);
  writeFileSync(join(t.root, 'code.js'), 'BUG\n');
  t.cli('start', 'small', 'demo');
  expect(t.state().baseline).toEqual(['test']);
  writeFileSync(join(t.root, 'build.txt'), 'BUG\n');
  t.work('BUG\n');
  const out = t.cli('gate');
  expect(out).toContain('build failed');
  expect(out).toContain('Still failing, as before this run: test.');
  expect(t.state().passed.gate).toBeUndefined();
  expect(t.state().failures).toEqual([expect.stringContaining('build failed')]);
});

test('a check that gets fixed and broken again fails the gate', () => {
  const t = setup();
  writeFileSync(join(t.root, 'code.js'), 'BUG\n');
  t.cli('start', 'small', 'demo');
  t.work(GOOD);
  expect(t.cli('gate')).toContain('Gate passed: test.');
  expect(t.state().baseline).toEqual([]);
  expect(t.diff()).not.toContain('Still failing');
  t.work('BUG\n');
  expect(t.cli('gate')).toContain('test failed');
});

test('a run saved without a baseline fails on any failing check', () => {
  const t = setup();
  writeFileSync(join(t.root, 'code.js'), 'BUG\n');
  t.cli('start', 'small', 'demo');
  const old = t.state();
  delete old.baseline;
  writeFileSync(join(t.root, '.crewloop/runs', old.id, 'state.json'), JSON.stringify(old));
  t.work('BUG\n');
  expect(t.cli('gate')).toContain('test failed');
});

test('a check that times out or cannot start is not excused', () => {
  const root = project({ 'slow.cjs': 'setTimeout(() => {}, 3000);\n' });
  for (const [command, budget] of [['node slow.cjs', 500], ['no-such-command-here', 5000]] as const) {
    expect(runChecks(root, { test: command }, budget).failed).toMatchObject([{ completed: false }]);
    expect(runGate(root, { test: command }, budget, ['test']).failure).toContain('test failed');
  }
});

test("cmd.exe's unknown command message counts as not started, on Windows only", () => {
  const unknown = "'nope' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n";
  expect(notStarted(1, unknown, 'win32')).toBe(true);
  expect(notStarted(1, unknown, 'linux')).toBe(false);
  expect(notStarted(1, 'AssertionError: expected 1 to be 2', 'win32')).toBe(false);
  expect(notStarted(127, '', 'linux')).toBe(true);
});

test('a minor-only tester report passes, uses no retry and is listed at the end', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  t.cli('prove', '--skip', 'not under test');
  t.work('export const value = 2;\n');
  t.cli('gate');
  t.agent('tester', { verdict: 'fail', failures: [{ where: 'code.js:1', problem: 'vague name', severity: 'minor' }] });
  expect(t.state()).toMatchObject({ retries: 0, awaitingFix: false });
  expect(t.cli('finish')).toContain('Minor issues not fixed:\n- code.js:1 | vague name\n');
});

test('only the serious failures of a mixed report go back, for one retry', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  t.cli('prove', '--skip', 'not under test');
  t.work();
  t.cli('gate');
  const failures = [
    { problem: 'wrong value', severity: 'serious' },
    { problem: 'vague name', severity: 'minor' },
    { problem: 'unmarked' },
  ];
  t.agent('tester', { verdict: 'fail', failures });
  expect(t.state()).toMatchObject({ retries: 1, failures: ['wrong value', 'unmarked'], notes: { test: ['vague name'] } });

  // The next report replaces the notes.
  t.work('export const value = 2;\n');
  t.cli('gate');
  t.agent('tester', passing);
  const done = t.cli('finish');
  expect(done).toContain('Run complete');
  expect(done).not.toContain('Minor issues');
});

test("a passing evaluator's fixes are listed at the end", () => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  t.work('export const value = 2;\n');
  t.cli('gate');
  t.agent('tester', passing);
  t.agent('evaluator', { ...ratings(90), fixes: ['name it better'] });
  expect(t.cli('finish')).toContain('Minor issues not fixed:\n- name it better');
});

test('start names checks it could not finish, and a removed check is not called still failing', () => {
  const t = setup();
  twoChecks(t.root);
  writeFileSync(join(t.root, 'build.txt'), 'BUG\n');
  const path = join(t.root, '.crewloop/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...config, commands: { ...config.commands, e2e: 'no-such-command-here' } }));
  expect(t.cli('start', 'small', 'demo')).toContain('Could not finish: e2e.');

  writeFileSync(path, JSON.stringify({ ...config, commands: { test: config.commands.test } }));
  t.work('export const value = 2;\n');
  expect(t.cli('gate')).toContain('Gate passed: test.');
  expect(t.diff()).not.toContain('Still failing');
});

test('records what each stage caught, once per counted failure', () => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  t.work('export const value = "BUG";\n');
  t.cli('gate');
  t.cli('gate');
  t.work();
  t.cli('gate');
  t.agent('tester', { verdict: 'fail', failures: ['breaks on empty input'] });
  t.work();
  t.cli('gate');
  t.agent('tester', { verdict: 'fail', failures: [{ severity: 'minor' }] });
  t.agent('evaluator', { ...ratings(90), unmet: [2] });
  expect(t.state().caught).toEqual([
    { stage: 'gate', failures: [expect.stringContaining('test failed')] },
    { stage: 'test', failures: ['breaks on empty input'] },
    { stage: 'evaluate', failures: ['criterion 2 is not met'] },
  ]);
  expect(t.state().notes.test).toEqual([]);
});

test('records a gate failure found by finish', () => {
  const t = setup();
  t.cli('start', 'trivial', 'demo');
  writeFileSync(join(t.root, 'code.js'), 'export const value = "BUG";\n');
  t.cli('finish');
  expect(t.state().caught).toEqual([{ stage: 'gate', failures: [expect.stringContaining('test failed')] }]);
});

/** A run with a two-part contract, and a way to attempt an edit as some agent. */
function owned(contract = 'Part 1: code.js, src/api/\n- Part 2: `docs/**`\n') {
  const t = setup();
  t.cli('start', 'full', 'demo');
  if (contract) writeFileSync(join(t.root, '.crewloop/runs', t.state().id, 'contract.md'), contract);
  const edit = (agent: string | undefined, path: string, id = agent, tool = 'Edit') =>
    t.hook({
      hook_event_name: 'PreToolUse',
      tool_name: tool,
      agent_type: agent,
      agent_id: id,
      tool_input: { [tool === 'NotebookEdit' ? 'notebook_path' : 'file_path']: resolve(t.root, path) },
    })?.hookSpecificOutput.permissionDecisionReason as string | undefined;
  const worker = (path: string, id = 'w1') => edit('crewloop-worker', path, id);
  return { ...t, edit, worker };
}

test('a worker is kept to the part its first edit chose', () => {
  const t = owned();
  expect(t.worker('other.js')).toContain('Part 1: code.js, src/api/; Part 2: docs/');
  expect(t.state().claims).toBeUndefined();
  expect(t.worker('src/api/new/a.js')).toBeUndefined();
  expect(t.worker('code.js')).toBeUndefined();
  const denied = t.worker('docs/a.md');
  expect(denied).toContain('only: code.js, src/api/.');
  expect(denied).toContain('STATUS: blocked');
  expect(t.worker('src/api/../other.js')).toContain('outside your part');
  expect(t.worker('src/apix.js')).toContain('outside your part');
  expect(t.worker('docs/a.md', 'w2')).toBeUndefined();
  expect(t.worker('code.js', 'w2')).toContain('only: docs/.');
  expect(t.edit('crewloop-worker', 'code.js', 'w2', 'NotebookEdit')).toContain('outside your part');
  expect(t.state().claims).toEqual({ w1: 1, w2: 2 });
});

test('the tester may edit only test files, and no crewloop agent may edit .crewloop', () => {
  const t = owned('');
  expect(t.edit('crewloop-tester', 'code.js')).toContain('only test files');
  expect(t.edit('crewloop-tester', 'tests/code.js')).toBeUndefined();
  expect(t.edit('crewloop-tester', 'src/code.test.js', undefined, 'Write')).toBeUndefined();
  expect(t.edit('crewloop-tester', '.crewloop/runs/x/test/a.js')).toContain('under .crewloop/');
  expect(t.edit('crewloop-worker', '.crewloop/config.json')).toContain('under .crewloop/');
});

test('ownership follows links and ignores paths outside the project', () => {
  const t = owned();
  const outside = project({ 'a.js': '' });
  expect(t.worker(join(outside, 'a.js'))).toBeUndefined();
  mkdirSync(join(t.root, 'src/api'), { recursive: true });
  mkdirSync(join(t.root, 'lib'));
  // A junction needs no special rights on Windows.
  symlinkSync(join(t.root, 'lib'), join(t.root, 'src/api/lib'), 'junction');
  expect(t.worker('src/api/lib/a.js')).toContain('lib/a.js is outside your part');
  symlinkSync(t.root, join(outside, 'back'), 'junction');
  expect(t.worker(join(outside, 'back/other.js'))).toContain('outside your part');
});

test('the main session, other agents and runs that are not active are never affected', () => {
  const t = owned();
  expect(t.edit(undefined, 'other.js')).toBeUndefined();
  expect(t.edit(undefined, '.crewloop/config.json')).toBeUndefined();
  expect(t.edit('general-purpose', 'other.js')).toBeUndefined();
  expect(t.edit('crewloop-tester', 'code.js')).toBeDefined();
  t.cli('pause');
  expect(t.edit('crewloop-tester', 'code.js')).toBeUndefined();
  t.cli('cancel');
  expect(t.worker('other.js')).toBeUndefined();
});

test.each(['', 'Parts: code.js\n', 'Part 1: src/*.js\n', 'Part 1: code.js\nPart 2: the docs\n'])(
  'without readable Part lines (%j) workers are not restricted, and the gate says so',
  (contract) => {
    const t = owned(contract);
    expect(t.worker('other.js')).toBeUndefined();
    expect(t.cli('gate')).toContain('file ownership is not enforced');
  },
);

test('a readable contract gives no ownership warning', () => {
  expect(owned().cli('gate')).not.toContain('ownership');
});

/** A solo run with its change made by the main session. */
function solo(...flags: string[]) {
  const t = setup();
  t.cli('start', 'solo', 'demo', ...flags);
  const write = (code: string) => writeFileSync(join(t.root, 'code.js'), code);
  write('export const value = 2;\n');
  return { ...t, write };
}

test('a solo run finishes after the gate and a passing review, not before', () => {
  const t = solo();
  expect(t.launch('evaluator')).toContain('Too early');
  expect(t.cli('gate')).toContain('Start crewloop-evaluator');
  expect(t.cli('finish')).toContain('Start crewloop-evaluator');
  expect(t.state().status).toBe('active');
  expect(t.launch('evaluator')).toBeUndefined();
  t.agent('evaluator', ratings(90));
  expect(t.cli('finish')).toContain('Run complete: solo tier, 0 retries, score 90');
});

test('a failed solo review uses one retry, and passes once the code is fixed', () => {
  const t = solo();
  t.cli('gate');
  t.agent('evaluator', { ...ratings(70), fixes: ['name it better'] });
  expect(t.cli('status')).toMatch(/Fix these yourself[\s\S]*name it better/);
  expect(t.stop().reason).toContain('Fix these yourself');
  // The same code gets no second review, and checking it again costs nothing.
  expect(t.cli('gate')).toMatch(/already failed this code[\s\S]*name it better/);
  expect(t.launch('evaluator')).toContain('already failed this code');
  t.agent('evaluator', ratings(100), 'second');
  expect(t.state().passed.evaluate).toBeUndefined();
  t.agent('evaluator', ratings(70), 'third');
  expect(t.state().retries).toBe(1);

  t.write('export const value = 3;\n');
  t.cli('gate');
  expect(t.launch('evaluator')).toBeUndefined();
  t.agent('evaluator', ratings(90));
  expect(t.cli('finish')).toContain('Run complete: solo tier, 1 retries');
});

test('repeated solo failures count once per change, then escalate', () => {
  const t = solo();
  t.write('BUG\n');
  t.cli('gate');
  t.cli('gate');
  expect(t.state().retries).toBe(1);
  for (let i = 0; i < 2; i++) {
    t.write(`export const value = ${i + 3};\n`);
    t.cli('gate');
    t.agent('evaluator', ratings(10));
  }
  expect(t.state()).toMatchObject({ status: 'active', retries: 3 });
  t.write('BUG again\n');
  expect(t.cli('gate')).toContain('Out of retries');
  expect(t.state().status).toBe('escalated');
});

test('solo runs start no worker or tester', () => {
  const t = solo();
  for (const name of ['worker', 'tester']) {
    expect(t.launch(name)).toMatch(new RegExp(`Solo runs have no crewloop-${name}[\\s\\S]*cli.js gate`));
  }
  expect(t.cli('gate')).not.toContain('ownership');
});

test('a solo run needs proof of its fix only with --fix', () => {
  const finish = (t: ReturnType<typeof solo>) => {
    t.cli('gate');
    t.agent('evaluator', ratings(90));
    return t.cli('finish');
  };
  expect(finish(solo())).toContain('Run complete');
  const t = solo('--fix');
  // Reaching the proof again costs another review, so it counts each time and ends at the limit.
  for (let retries = 1; retries <= 3; retries++) {
    expect(finish(t)).toContain('No test was added or changed');
    expect(t.state()).toMatchObject({ status: 'active', retries, awaitingFix: true });
  }
  expect(finish(t)).toContain('Out of retries');
  expect(t.state().status).toBe('escalated');
});

test.each([
  '## Part 1: code.js\n',
  '**Part 1**: code.js\n',
  'Part 1 (api): code.js\n',
  '- Part 1: code.js\nPart 2 - docs/\n',
  '- [ ] Part 1: code.js\n',
  'Part 1: code.js\n- [x] Part 2: docs/\n',
])('a line that starts like a part line but does not parse (%j) leaves workers unrestricted', (contract) => {
  const t = owned(contract);
  expect(t.worker('other.js')).toBeUndefined();
  expect(t.cli('gate')).toContain('file ownership is not enforced');
});

test('an existing folder listed without a slash is a folder', () => {
  const t = owned('Part 1: src\r\nPart 2: docs/\r\n');
  mkdirSync(join(t.root, 'src'));
  expect(t.worker('src/a.js')).toBeUndefined();
  expect(t.worker('other.js')).toContain('only: src/.');
});

/** A small run whose one part is code.js, with `setup` changes made before it starts. */
function checked(prepare: (t: ReturnType<typeof setup>) => void = () => {}, part = 'code.js') {
  const t = setup();
  prepare(t);
  t.cli('start', 'small', 'demo');
  writeFileSync(join(t.root, '.crewloop/runs', t.state().id, 'contract.md'), `Part 1: ${part}\n`);
  const write = (path: string, text = 'changed\n') => {
    mkdirSync(dirname(join(t.root, path)), { recursive: true });
    writeFileSync(join(t.root, path), text);
  };
  const tester = () => t.hook({ hook_event_name: 'SubagentStart', agent_type: 'crewloop-tester', agent_id: 'tester' });
  return { ...t, write, tester };
}

test('a file changed by any means outside every part fails the gate, as one retry', () => {
  const t = checked();
  t.work('export const value = 2;\n');
  t.write('src/New.js');
  rmSync(join(t.root, 'check.cjs'));
  const out = t.cli('gate');
  expect(out).toContain('Changed outside every part:\ncheck.cjs\nsrc/New.js\nAdd them to a part in contract.md, or ask the user before undoing anything. Never use git checkout or git restore');
  // The checks didn't run, or the missing script would have failed them.
  expect(out).not.toContain('test failed');
  t.cli('gate');
  expect(t.state()).toMatchObject({ retries: 1, awaitingFix: true });
  expect(t.state().passed.gate).toBeUndefined();

  git(t.root, 'checkout', '--', 'check.cjs');
  rmSync(join(t.root, 'src'), { recursive: true });
  expect(t.cli('gate')).toContain('Gate passed');
});

test('earlier uncommitted work is exempt until it changes or is put back', () => {
  const t = checked(({ root }) => {
    writeFileSync(join(root, 'mine.js'), 'mine\n');
    writeFileSync(join(root, 'package.json'), '{"scripts":{"test":"node check.cjs"} }');
  });
  expect(t.cli('gate')).toContain('Gate passed');
  git(t.root, 'checkout', '--', 'package.json');
  t.write('mine.js');
  expect(t.cli('gate')).toContain('outside every part:\nmine.js\npackage.json\n');
});

test('files the checks write are exempt, at the start and in a gate', () => {
  const t = checked(({ root }) => {
    const out = "const fs=require('fs');fs.writeFileSync('report.txt',String(Math.random()));";
    writeFileSync(join(root, 'check.cjs'), `${out}if(fs.existsSync('.crewloop/flag'))fs.writeFileSync('later.txt',String(Math.random()));`);
    commit(root);
  });
  writeFileSync(join(t.root, '.crewloop/flag'), '');
  t.work('export const value = 2;\n');
  // New in a gate, so the checks have to write it twice.
  expect(t.cli('gate')).toContain('Changed while the checks ran: later.txt');
  expect(t.cli('gate')).toContain('Gate passed');
  expect(t.state().exempt.sort()).toEqual(['later.txt', 'report.txt']);
  expect(t.cli('gate')).toContain('Gate passed');
});

test('a tester that changes source by any means is sent back, even if it passed', () => {
  const t = checked();
  t.work('export const value = 2;\n');
  t.cli('gate');
  t.tester();
  t.write('code.js', 'export const value = 3;\n');
  t.write('tests/a.test.js');
  t.agent('tester', passing);
  expect(t.state()).toMatchObject({ retries: 1, failures: [expect.stringMatching(/^tester changed source files: code\.js\. Ask the user before undoing anything, and never use git checkout or git restore/)] });
  expect(t.state().passed.test).toBeUndefined();
});

test("a tester's new tests are accepted by the gate until someone else changes them", () => {
  const t = checked();
  t.work('export const value = 2;\n');
  t.cli('gate');
  t.tester();
  t.write('tests/a.test.js');
  t.agent('tester', { ...passing, tests_added: ['tests/a.test.js'] });
  expect(t.state()).toMatchObject({ retries: 0 });
  expect(t.cli('gate')).toContain('Gate passed');
  t.write('tests/a.test.js', 'weakened\n');
  expect(t.cli('gate')).toContain('outside every part:\ntests/a.test.js');
});

test('solo and trivial runs have no ownership check, nor does a part with an over-long path break one', () => {
  const t = solo();
  writeFileSync(join(t.root, '.crewloop/runs', t.state().id, 'contract.md'), 'Part 1: code.js\n');
  writeFileSync(join(t.root, 'other.js'), 'x\n');
  expect(t.cli('gate')).toContain('Gate passed');

  const long = checked(undefined, `code.js, ${'a'.repeat(5000)}`);
  long.write('other.js');
  expect(long.cli('gate')).toContain('outside every part:\nother.js');
});

test('a denied edit names the path as written', () => {
  expect(owned().worker('Other/New.js')).toContain('Other/New.js is outside your part');
});

test('an ignored second solo review leaves the notes alone', () => {
  const t = solo();
  t.cli('gate');
  t.agent('evaluator', { ...ratings(70), fixes: ['name it better'] });
  const before = t.state();
  t.agent('evaluator', { ...ratings(100), fixes: ['something else'] }, 'second');
  expect(t.state().notes).toEqual(before.notes);
});

test('a re-stamped file is not a change, even with index refresh off, and the index stays as it was', () => {
  const t = checked(({ root }) => void git(root, 'config', 'diff.autoRefreshIndex', 'false'));
  const index = () => readFileSync(join(t.root, '.git/index'));
  const before = index();
  utimesSync(join(t.root, 'check.cjs'), new Date(0), new Date(0));
  expect(t.cli('gate')).toContain('Gate passed');
  expect(index()).toEqual(before);
});

test.each(['is interrupted', 'sends unreadable reports'])("a tester that %s still leaves its tests accepted, not its source changes", (how) => {
  const t = checked();
  t.work('export const value = 2;\n');
  t.cli('gate');
  t.tester();
  t.write('tests/a.test.js');
  if (how === 'sends unreadable reports') expect(t.agent('tester', 'all good').decision).toBe('block');
  t.write('other.js');
  expect(t.cli('gate')).toContain('outside every part:\nother.js\nAdd them to a part');
  rmSync(join(t.root, 'other.js'));
  expect(t.cli('gate')).toContain('Gate passed');
  // Once taken, a later edit is no longer the tester's.
  t.write('tests/a.test.js', 'weakened\n');
  expect(t.cli('gate')).toContain('outside every part:\ntests/a.test.js');
});

test("the next tester's start accepts the tests an interrupted one left", () => {
  const t = checked();
  t.tester();
  t.write('tests/a.test.js');
  t.hook({ hook_event_name: 'SubagentStart', agent_type: 'crewloop-tester', agent_id: 'second' });
  t.agent('tester', passing, 'second');
  expect(t.state().snapshot['tests/a.test.js']).toBeDefined();
});

const begin = (t: ReturnType<typeof setup>, id: string, name = 'crewloop-worker') =>
  t.hook({ hook_event_name: 'SubagentStart', agent_type: name, agent_id: id });
const prompt = (t: ReturnType<typeof setup>, extra: object = {}) =>
  t.hook({ hook_event_name: 'UserPromptSubmit', ...extra })?.hookSpecificOutput.additionalContext as string | undefined;
const afterAgent = (t: ReturnType<typeof setup>, extra: object = {}) =>
  t.hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent', ...extra })?.hookSpecificOutput as
    | { hookEventName: string; additionalContext: string }
    | undefined;

test('hands the next step over once, with the failures to send back', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  t.work('export const value = 2;\n');
  expect(afterAgent(t)).toMatchObject({ hookEventName: 'PostToolUse', additionalContext: expect.stringContaining('cli.js gate') });
  expect(prompt(t)).toBeUndefined();

  t.cli('gate');
  t.agent('tester', { verdict: 'fail', failures: ['rounding is wrong'] });
  const step = prompt(t);
  expect(step).toContain('Resume the same worker');
  expect(step).toContain('- rounding is wrong');
  expect(afterAgent(t)).toBeUndefined();
});

test('hands over the escalation when a report uses the last retry', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  for (let i = 0; i < 4; i++) {
    t.work('export const value = 2;\n');
    t.cli('gate');
    t.agent('tester', { verdict: 'fail', failures: [`still wrong ${i}`] });
  }
  expect(t.state().status).toBe('escalated');
  expect(prompt(t)).toContain('Out of retries');
  expect(prompt(t)).toBeUndefined();
});

test('the next-step hooks stay silent and change nothing when there is nothing to hand over', () => {
  const t = setup();
  const silent = (extra: object = {}) => {
    expect(prompt(t, extra)).toBeUndefined();
    expect(afterAgent(t, extra)).toBeUndefined();
  };
  silent();
  t.cli('start', 'small', 'demo');
  const before = t.state();
  silent();
  expect(t.state()).toEqual(before);

  t.work('export const value = 2;\n');
  const pending = t.state();
  silent({ session_id: 'another chat' });
  silent({ agent_id: 'inside an agent' });
  const config = join(t.root, '.crewloop/config.json');
  const saved = readFileSync(config, 'utf8');
  rmSync(config);
  silent();
  expect(t.state()).toEqual(pending);
  writeFileSync(config, saved);
  t.cli('cancel');
  silent();
});

test('a command that prints the next step leaves nothing to hand over', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  t.work('export const value = 2;\n');
  t.cli('status');
  expect(prompt(t)).toBeUndefined();
});

test('waits for every running worker', () => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  begin(t, 'a');
  begin(t, 'b');
  t.agent('worker', 'STATUS: done', 'a');
  expect(prompt(t)).toBeUndefined();
  expect(t.agent('worker', 'unreadable', 'b').decision).toBe('block');
  expect(afterAgent(t)).toBeUndefined();
  t.agent('worker', 'STATUS: done', 'b');
  expect(prompt(t)).toContain('cli.js gate');
});

test('a worker whose report is finally rejected, or who was interrupted, is not waited for forever', () => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  begin(t, 'a');
  begin(t, 'b');
  t.agent('worker', 'STATUS: done', 'a');
  for (let i = 0; i < 3; i++) t.agent('worker', 'unreadable', 'b');
  expect(prompt(t)).toContain('cli.js gate');

  begin(t, 'interrupted');
  t.cli('gate');
  t.agent('tester', passing);
  expect(prompt(t)).toContain('crewloop-evaluator');
});

test('says a worker was blocked, even if another finished after it', () => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  t.agent('worker', 'STATUS: blocked', 'a');
  expect(prompt(t)).toMatch(/reported it was blocked.*[\s\S]*Start crewloop-worker/);

  begin(t, 'a');
  begin(t, 'b');
  t.agent('worker', 'STATUS: blocked', 'a');
  t.agent('worker', 'STATUS: done', 'b');
  expect(prompt(t)).toContain('reported it was blocked');
});

test("a tester that changed source keeps its own serious failures, naming at most 10 files", () => {
  const t = checked();
  t.work('export const value = 2;\n');
  t.cli('gate');
  t.tester();
  for (let i = 10; i < 22; i++) t.write(`src/f${i}.js`);
  t.agent('tester', { verdict: 'fail', failures: ['rounding is wrong', { problem: 'typo', severity: 'minor' }] });
  const [changed, ...own] = t.state().failures;
  expect(changed).toContain('src/f19.js and 2 more. Ask the user before undoing anything');
  expect(changed).not.toContain('src/f20.js');
  expect(own).toEqual(['rounding is wrong']);
});

/** A run under a budget, with a transcript the test writes into. */
function budgeted(tier: string, tokenBudget?: number) {
  const t = setup();
  const config = join(t.root, '.crewloop/config.json');
  const settings = JSON.parse(readFileSync(config, 'utf8'));
  writeFileSync(config, JSON.stringify({ ...settings, tokenBudget }));
  const claude = project();
  vi.stubEnv('CLAUDE_CONFIG_DIR', claude);
  mkdirSync(join(claude, 'projects/p'), { recursive: true });
  let replies = 0;
  const spend = (output: number, chat = SESSION) =>
    appendFileSync(
      join(claude, `projects/p/${chat}.jsonl`),
      `${JSON.stringify({
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: { id: `m${replies++}`, model: 'sonnet', usage: { output_tokens: output, cache_read_input_tokens: 1_000_000 } },
      })}\n`,
    );
  t.cli('start', tier, 'demo');
  return { ...t, claude, spend };
}

test.each([undefined, 0])('with a budget of %s, nothing is paused', (budget) => {
  const t = budgeted('small', budget);
  t.spend(5000);
  expect(t.launch('worker')).toBeUndefined();
  t.work('export const value = 2;\n');
  t.cli('gate');
  expect(t.state().status).toBe('active');
});

test('a run over its budget is paused before an agent starts, and each resume allows one more', () => {
  const t = budgeted('full', 1000);
  t.spend(900);
  expect(t.launch('worker')).toBeUndefined();
  t.spend(200);
  const denied = t.launch('worker');
  expect(denied).toContain('used 1,100 tokens, over its budget of 1,000');
  expect(denied).toContain('Ask the user');
  expect(denied).toMatch(/cli\.js resume[\s\S]*cli\.js cancel/);
  expect(denied).not.toContain('finish');
  expect(t.state().status).toBe('paused');
  expect(t.launch('scout')).toContain('over its budget');
  expect(t.cli('finish')).toContain('over its budget');

  expect(t.cli('resume')).toContain('crewloop-worker');
  t.spend(900);
  expect(t.launch('worker')).toBeUndefined();
  t.spend(200);
  expect(t.launch('worker')).toContain('used 2,200 tokens, over its budget of 2,100');
});

test("counts its agents' tokens, pauses after a report and hands that over", () => {
  const t = budgeted('full', 1000);
  mkdirSync(join(t.claude, 'projects/p', SESSION, 'subagents'), { recursive: true });
  t.spend(600);
  t.spend(600, `${SESSION}/subagents/agent-a`);
  t.work('export const value = 2;\n');
  expect(t.state().status).toBe('paused');
  expect(prompt(t)).toContain('over its budget of 1,000');
});

test('the gate pauses a run over its budget, and finishing is still allowed', () => {
  const t = budgeted('trivial', 1000);
  t.spend(10);
  expect(t.cli('gate')).not.toContain('budget');
  t.spend(2000);
  expect(t.cli('gate')).toMatch(/over its budget[\s\S]*Every stage has passed[\s\S]*cli\.js finish/);
  expect(t.state().status).toBe('paused');
  expect(t.cli('finish')).toContain('Run complete');
});

test('a run resumed in another chat still counts the earlier one', () => {
  const t = budgeted('full', 1000);
  t.spend(1100);
  t.launch('worker');
  const resumed = spawnSync(process.execPath, ['.crewloop/runtime/cli.js', 'resume'], {
    cwd: t.root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 'second' },
  }).stdout;
  expect(resumed).toContain('crewloop-worker');
  expect(t.state()).toMatchObject({ session: 'second', allowance: 2100, status: 'active' });
});

test.each(['missing', 'unreadable', 'unknown'])('a %s transcript means no limit', (how) => {
  const t = budgeted('full', 1);
  const file = join(t.claude, 'projects/p', `${SESSION}.jsonl`);
  if (how === 'unreadable') mkdirSync(file);
  if (how === 'unknown') writeFileSync(file, 'not json\nnull\n[1]\n{"type":"assistant","message":"new shape"}\n');
  expect(t.launch('worker')).toBeUndefined();
  t.work('export const value = 2;\n');
  expect(t.cli('gate')).toContain('Gate passed');
  expect(t.state().status).toBe('active');
});

test('status and the stop hook warn of a blocked worker, and the stop hook says it only once', () => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  t.agent('worker', 'STATUS: blocked', 'a');
  expect(t.cli('status')).toContain('reported it was blocked');
  t.agent('worker', 'STATUS: blocked', 'a');
  expect(t.stop().reason).toContain('reported it was blocked');
  expect(prompt(t)).toBeUndefined();
});

test('another agent starting keeps the blocked warning for the next hand-over', () => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  t.agent('worker', 'STATUS: blocked', 'a');
  begin(t, 'b', 'crewloop-tester');
  expect(prompt(t)).toBeUndefined();
  t.agent('tester', passing, 'b');
  expect(prompt(t)).toContain('reported it was blocked');
});

test('status after an escalation says it, so no hook repeats it', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  for (let i = 0; i < 4; i++) {
    t.work('export const value = 2;\n');
    t.cli('gate');
    t.agent('tester', { verdict: 'fail', failures: [`still wrong ${i}`] });
  }
  expect(t.cli('status')).toContain('Out of retries');
  expect(prompt(t)).toBeUndefined();
});

test('a finally rejected report hands over the next step, saying it was unreadable', () => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  begin(t, 'a');
  for (let i = 0; i < 3; i++) t.agent('worker', 'unreadable', 'a');
  expect(prompt(t)).toMatch(/report couldn't be read[\s\S]*Start crewloop-worker/);
});

test('a budget pause keeps a still-running worker out of .crewloop/ and other parts', () => {
  const t = budgeted('full', 1000);
  writeFileSync(join(t.root, '.crewloop/runs', t.state().id, 'contract.md'), '## Parts\nPart 1: code.js\nPart 2: other.js\n');
  const edit = (file: string) =>
    t.hook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      agent_type: 'crewloop-worker',
      agent_id: 'a',
      tool_input: { file_path: join(t.root, file) },
    });
  expect(edit('code.js')).toBeUndefined();
  expect(edit('other.js')).toBeDefined();
  t.spend(2000);
  // A second worker is refused, which pauses the run while the first is still running.
  expect(t.launch('worker')).toContain('over its budget');
  expect(edit('other.js')).toBeDefined();
  expect(edit('.crewloop/config.json')).toBeDefined();
});

test('with the budget off, no transcript is read', () => {
  const t = budgeted('small', 0);
  t.spend(5000);
  const seen = join(t.claude, 'read');
  // Notes any read under the transcript folder.
  const watch = project({
    'watch.mjs': `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
for (const name of ['readFileSync', 'readdirSync']) {
  const real = fs[name];
  fs[name] = (path, ...rest) => {
    if (String(path).startsWith(process.env.CLAUDE_CONFIG_DIR)) fs.writeFileSync(${JSON.stringify(seen)}, '');
    return real(path, ...rest);
  };
}
syncBuiltinESMExports();
`,
  });
  const gate = () =>
    spawnSync(process.execPath, ['--import', pathToFileURL(join(watch, 'watch.mjs')).href, '.crewloop/runtime/cli.js', 'gate'], {
      cwd: t.root,
      env: { ...process.env, CLAUDE_CODE_SESSION_ID: SESSION },
    });
  gate();
  expect(existsSync(seen)).toBe(false);
  const config = join(t.root, '.crewloop/config.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), tokenBudget: 1_000_000 }));
  gate();
  expect(existsSync(seen)).toBe(true);
});

/** The runtime command line as another chat would run it. */
const elsewhere = (root: string, command: string) =>
  spawnSync(process.execPath, ['.crewloop/runtime/cli.js', command], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 'second' },
  }).stdout;

test('a run resumed in another chat is named, and pauses on the two chats together', () => {
  const t = budgeted('trivial', 1000);
  t.spend(1100);
  t.cli('gate');
  expect(elsewhere(t.root, 'resume')).toContain(`Resuming run ${t.state().id}, started in another chat.`);
  t.spend(600, 'second');
  expect(elsewhere(t.root, 'gate')).not.toContain('over its budget');
  t.spend(500, 'second');
  // Neither chat alone has used 2,100.
  expect(elsewhere(t.root, 'gate')).toContain('used 2,200 tokens, over its budget of 2,100');
});

test.each(['blocked', 'unread'])('gate says a held %s warning before the next step', (kind) => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  if (kind === 'blocked') t.agent('worker', 'STATUS: blocked', 'a');
  else {
    begin(t, 'a');
    for (let i = 0; i < 3; i++) t.agent('worker', 'unreadable', 'a');
  }
  begin(t, 'b');
  expect(prompt(t)).toBeUndefined();
  expect(t.state().handoff).toMatchObject({ [kind]: true, held: true });
  expect(t.cli('gate')).toMatch(kind === 'blocked' ? /reported it was blocked[\s\S]*Start crewloop/ : /couldn't be read[\s\S]*Start crewloop/);
});

// What an independent review found.

const report = (t: ReturnType<typeof setup>, name: string, id: string, body: unknown) =>
  t.hook({
    hook_event_name: 'SubagentStop',
    agent_type: `crewloop-${name}`,
    agent_id: id,
    last_assistant_message: typeof body === 'string' ? body : JSON.stringify(body),
  });

/** A run with a passed gate, waiting for its review. */
function reviewing() {
  const t = setup();
  t.cli('start', 'solo', 'demo');
  writeFileSync(join(t.root, 'code.js'), 'export const value = 2;\n');
  t.cli('gate');
  return t;
}

test('a review pass does not count for code edited while it ran', () => {
  const t = reviewing();
  begin(t, 'e', 'crewloop-evaluator');
  writeFileSync(join(t.root, 'code.js'), 'export const value = 999;\n');
  report(t, 'evaluator', 'e', ratings(100));
  expect(t.state().passed.evaluate).toBeUndefined();
  expect(prompt(t)).toMatch(/code changed while it ran[\s\S]*cli\.js gate/);
});

test('a tester pass counts when only its own tests changed', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  t.work('export const value = 2;\n');
  t.cli('gate');
  begin(t, 'x', 'crewloop-tester');
  mkdirSync(join(t.root, 'tests'));
  writeFileSync(join(t.root, 'tests/a.test.js'), '// new\n');
  report(t, 'tester', 'x', passing);
  expect(t.state().passed.test).toBeDefined();
});

test('a resumed reviewer cannot pass code it has no record of, but a new one can', () => {
  const t = reviewing();
  begin(t, 'e', 'crewloop-evaluator');
  report(t, 'evaluator', 'e', { ...ratings(40), fixes: ['fix it'] });
  writeFileSync(join(t.root, 'code.js'), 'export const value = 3;\n');
  t.cli('gate');
  report(t, 'evaluator', 'e', ratings(100));
  expect(t.state().passed.evaluate).toBeUndefined();
  expect(t.cli('status')).toContain("isn't known which code it started on");
  begin(t, 'f', 'crewloop-evaluator');
  report(t, 'evaluator', 'f', ratings(100));
  expect(t.state().passed.evaluate).toBeDefined();
});

test('an agent left over from an earlier run is ignored', () => {
  const t = reviewing();
  begin(t, 'old', 'crewloop-evaluator');
  t.cli('start', 'solo', 'next');
  t.cli('gate');
  report(t, 'evaluator', 'old', ratings(100));
  expect(t.state().passed.evaluate).toBeUndefined();
  expect(prompt(t)).toContain('did not start in this run');
});

test('a pass is not accepted before the stage it needs', () => {
  const t = setup();
  t.cli('start', 'solo', 'demo');
  writeFileSync(join(t.root, 'code.js'), 'export const value = 2;\n');
  begin(t, 'e', 'crewloop-evaluator');
  report(t, 'evaluator', 'e', ratings(100));
  expect(t.state().passed.evaluate).toBeUndefined();
});

test('a gate does not carry a review pass onto code changed while it ran', () => {
  const t = setup();
  const path = join(t.root, '.crewloop/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  // Stands in for an edit made while the checks run.
  const poke = "node -e \"const fs=require('fs');if(fs.existsSync('.crewloop/poke'))fs.appendFileSync('code.js','//x')\"";
  writeFileSync(path, JSON.stringify({ ...config, commands: { ...config.commands, poke } }));
  commit(t.root);
  t.cli('start', 'solo', 'demo');
  writeFileSync(join(t.root, 'code.js'), 'export const value = 2;\n');
  t.cli('gate');
  t.agent('evaluator', ratings(100));
  writeFileSync(join(t.root, '.crewloop/poke'), '');
  const out = t.cli('finish');
  expect(out).toContain('Changed while the checks ran: code.js');
  expect(out).not.toContain('Run complete');
});

test.each(['status', 'resume', 'cancel'])('%s reaches a paused run from another chat and says which', (command) => {
  const t = setup();
  t.cli('start', 'full', 'demo');
  t.cli('pause');
  const { id } = t.state();
  const out = spawnSync(process.execPath, ['.crewloop/runtime/cli.js', command], {
    cwd: t.root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: t.root, CLAUDE_CODE_SESSION_ID: 'session-2' },
  }).stdout;
  expect(out).toContain(`run ${id}, started in another chat.`);
  expect(t.state().status).toBe({ status: 'paused', resume: 'active', cancel: 'cancelled' }[command]);
});

function parted() {
  const t = setup();
  t.cli('start', 'full', 'demo');
  writeFileSync(join(t.root, '.crewloop/runs', t.state().id, 'contract.md'), 'Part 1: code.js\nPart 2: other.js\n');
  const edit = (id: string, file: string) => {
    t.hook({ hook_event_name: 'PreToolUse', tool_name: 'Edit', agent_type: 'crewloop-worker', agent_id: id, tool_input: { file_path: join(t.root, file) } });
    writeFileSync(join(t.root, file), 'export const value = 2;\n');
  };
  return { ...t, edit };
}

test('every part needs a worker, and a blocked one holds the build back', () => {
  const t = parted();
  begin(t, 'a');
  begin(t, 'b');
  report(t, 'worker', 'b', 'STATUS: blocked');
  t.edit('a', 'code.js');
  report(t, 'worker', 'a', 'STATUS: done');
  expect(t.state().passed.build).toBeUndefined();
  expect(t.cli('gate')).toContain('still blocked. Start crewloop-worker');
  begin(t, 'c');
  t.edit('c', 'other.js');
  report(t, 'worker', 'c', 'STATUS: done');
  expect(t.state().passed.build).toBeDefined();
});

test('names the part no worker built, and a fix round can still pass', () => {
  const t = parted();
  begin(t, 'a');
  t.edit('a', 'code.js');
  report(t, 'worker', 'a', 'STATUS: done');
  expect(prompt(t)).toContain('No worker has reported done for Part 2');
  begin(t, 'b');
  t.edit('b', 'other.js');
  report(t, 'worker', 'b', 'STATUS: done');
  t.cli('gate');
  t.agent('tester', { verdict: 'fail', failures: ['wrong'] });
  // Resumed, so it has no new start.
  report(t, 'worker', 'a', 'STATUS: blocked');
  expect(t.state().passed.build).toBeUndefined();
  report(t, 'worker', 'a', 'STATUS: done');
  expect(t.state()).toMatchObject({ awaitingFix: false, passed: { build: expect.any(String) } });
});

test('a further edit to a changed file in a nested repository changes the fingerprint', () => {
  const root = project({ 'code.js': GOOD });
  const nested = join(root, 'm');
  mkdirSync(nested);
  writeFileSync(join(nested, 'n'), 'inside\n');
  git(nested, 'init', '-q');
  commit(nested);
  git(root, 'init', '-q');
  commit(root);
  const base = startingPoint(root);
  for (const file of ['n', 'new']) {
    writeFileSync(join(nested, file), 'one\n');
    const once = fingerprint(root, base);
    writeFileSync(join(nested, file), 'two\n');
    expect(fingerprint(root, base)).not.toBe(once);
  }
});

test('waits out a lock left behind', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  mkdirSync(join(t.root, '.crewloop/runs/.lock'));
  expect(t.cli('pause')).toContain('Paused');
}, 60_000);

test('a resumed run is found although this chat has a newer closed one', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  t.cli('pause');
  const { id } = t.state();
  const other = (...args: string[]) =>
    spawnSync(process.execPath, ['.crewloop/runtime/cli.js', ...args], {
      cwd: t.root,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: t.root, CLAUDE_CODE_SESSION_ID: 'session-2' },
    }).stdout;
  // Runs are ordered by the time they were made.
  other('start', 'small', 'later');
  other('cancel');
  expect(other('resume')).toContain(`Resuming run ${id}`);
  expect(other('status')).toContain(`${id}: active`);
  expect(other('pause')).toContain('Paused');
});

test('files the checks write do not make a review stale', () => {
  const t = reviewing();
  begin(t, 'e', 'crewloop-evaluator');
  const file = join(t.root, '.crewloop/runs', t.state().id, 'state.json');
  writeFileSync(file, JSON.stringify({ ...t.state(), exempt: ['report.txt'] }));
  writeFileSync(join(t.root, 'report.txt'), 'written by a check\n');
  report(t, 'evaluator', 'e', ratings(100));
  expect(t.state().passed.evaluate).toBeDefined();
});

test('without Git, a resumed reviewer is told why its pass does not count', () => {
  const t = reviewing();
  rmSync(join(t.root, '.git'), { recursive: true, force: true });
  t.cli('start', 'solo', 'again');
  t.cli('gate');
  begin(t, 'e', 'crewloop-evaluator');
  report(t, 'evaluator', 'e', { ...ratings(40), fixes: ['fix it'] });
  t.cli('gate');
  report(t, 'evaluator', 'e', ratings(100));
  expect(t.cli('status')).toContain("isn't known which code it started on");
});

test('a section heading about a part does not switch ownership off', () => {
  const t = owned('## Part 1 criteria: runtime\n\nPart 1: code.js\n');
  expect(t.worker('other.js')).toContain('outside your part');
});

test('a heading for a part with no line of its own still switches ownership off', () => {
  const t = owned('Part 1: code.js\n## Part 2 files: docs/\n');
  expect(t.worker('other.js')).toBeUndefined();
});

const writesDuringGate = (script: string) =>
  checked(({ root }) => {
    writeFileSync(join(root, 'check.cjs'), `const fs=require('fs');if(fs.existsSync('.crewloop/flag')){${script}}`);
    commit(root);
  });

test('a file that changes while the checks run holds the gate once, without using a retry', () => {
  const t = writesDuringGate("fs.writeFileSync('report.txt',String(Math.random()))");
  writeFileSync(join(t.root, '.crewloop/flag'), '');
  t.work('export const value = 2;\n');
  expect(t.cli('gate')).toContain('Changed while the checks ran: report.txt. The gate has not passed: run it again.');
  expect(t.state().passed.gate).toBeUndefined();
  expect(t.state()).toMatchObject({ retries: 0, awaitingFix: false });
  expect(t.state().exempt).toEqual([]);
  // A second time, it is the checks' own writing.
  expect(t.cli('gate')).toContain('Gate passed');
  expect(t.state().exempt).toEqual(['report.txt']);
});

test('a one-off edit during a gate never becomes exempt', () => {
  const t = writesDuringGate("fs.writeFileSync('code.js','edited meanwhile\\n')");
  writeFileSync(join(t.root, '.crewloop/flag'), '');
  expect(t.cli('gate')).toContain('Changed while the checks ran: code.js');
  rmSync(join(t.root, '.crewloop/flag'));
  expect(t.cli('gate')).toContain('Gate passed');
  expect(t.state().exempt).toEqual([]);
});

test('what the checks write at start is exempt in a solo run too', () => {
  const t = setup();
  writeFileSync(join(t.root, 'check.cjs'), "require('fs').writeFileSync('report.txt',String(Math.random()))");
  commit(t.root);
  t.cli('start', 'solo', 'demo');
  expect(t.cli('gate')).toContain('Gate passed');
  expect(t.state().snapshot).toBeUndefined();
});

test.each(['gate', 'status'])('%s rechecks the build against the parts the contract has now', (command) => {
  const t = checked();
  const contract = join(t.root, '.crewloop/runs', t.state().id, 'contract.md');
  t.work('export const value = 2;\n');
  expect(t.state().passed.build).toBeDefined();
  writeFileSync(contract, 'Part 1: code.js\nPart 2: other.js\nPart 3: third.js\n');
  t.cli(command);
  expect(t.state().passed.build).toBeUndefined();
  expect(t.state().unbuilt).toContain('Part 2');
  writeFileSync(contract, 'Part 1: code.js\n');
  t.cli(command);
  expect(t.state().passed.build).toBeDefined();
  expect(t.state().unbuilt).toBeUndefined();
});

test('a check that rewrites the same content passes by the second gate', () => {
  const t = writesDuringGate("fs.writeFileSync('report.txt','same')");
  writeFileSync(join(t.root, '.crewloop/flag'), '');
  t.work('export const value = 2;\n');
  expect(t.cli('gate')).toContain('Changed while the checks ran: report.txt');
  expect(t.cli('gate')).toContain('Gate passed');
  expect(t.state()).toMatchObject({ retries: 0, exempt: ['report.txt'] });
});

test('a one-off edit outside every part during a gate fails the next one', () => {
  const t = writesDuringGate("fs.writeFileSync('other.js','edited meanwhile\\n')");
  writeFileSync(join(t.root, '.crewloop/flag'), '');
  t.work('export const value = 2;\n');
  expect(t.cli('gate')).toContain('Changed while the checks ran: other.js');
  rmSync(join(t.root, '.crewloop/flag'));
  expect(t.cli('gate')).toContain('outside every part:\nother.js\n');
  expect(t.state().exempt).toEqual([]);
  expect(t.state().passed.gate).toBeUndefined();
});

test('changing content with a fixed time still counts as the checks writing it', () => {
  const t = writesDuringGate("fs.writeFileSync('report.txt',String(Math.random()));fs.utimesSync('report.txt',new Date(0),new Date(0))");
  writeFileSync(join(t.root, '.crewloop/flag'), '');
  t.work('export const value = 2;\n');
  expect(t.cli('gate')).toContain('Changed while the checks ran: report.txt');
  expect(t.cli('gate')).toContain('Gate passed');
});

test('a contract that loses its part lines no longer waits for a part', () => {
  const t = checked();
  const contract = join(t.root, '.crewloop/runs', t.state().id, 'contract.md');
  t.work('export const value = 2;\n');
  writeFileSync(contract, 'Part 1: code.js\nPart 2: other.js\n');
  t.cli('status');
  expect(t.state().unbuilt).toContain('Part 2');
  writeFileSync(contract, 'no parts\n');
  t.cli('status');
  expect(t.state().unbuilt).toBeUndefined();
  expect(t.state().passed.build).toBeDefined();
});
