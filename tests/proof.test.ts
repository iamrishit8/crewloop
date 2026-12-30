// The proof of a fix, run through the installed scripts.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { startingPoint } from '../src/runtime/checks.js';
import { prove } from '../src/runtime/proof.js';
import { project } from './helpers.js';

const SESSION = 'session-1';
const BROKEN = 'module.exports = 1;\n';
const FIXED = 'module.exports = 2;\n';
/** Fails on the broken code. It needs a dependency that Git ignores. */
const REAL = "require('assert').strictEqual(require('../code.js'), require('dep'));\n";
/** Passes on both. */
const WEAK = "require('assert').ok(require('../code.js'));\n";
const CHECK = "const fs = require('fs'); for (const f of fs.readdirSync('test')) require('./test/' + f);\n";

function write(root: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

function git(cwd: string, ...args: string[]) {
  return spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).stdout;
}

/** Node keeps its own cache there too. */
const leftovers = (temp: string) => readdirSync(temp).filter((name) => name.startsWith('crewloop-'));

/** A committed project, in `sub` of its repository when given. */
function setup(sub = '', files: Record<string, string> = {}) {
  const repo = project();
  const root = join(repo, sub);
  write(repo, { '.gitignore': 'node_modules/\n' });
  write(root, {
    'code.js': BROKEN,
    'check.cjs': CHECK,
    'test/old.cjs': WEAK,
    'package.json': '{"scripts":{"test":"node check.cjs"}}',
    'node_modules/dep/index.js': FIXED,
    ...files,
  });
  const temp = project();
  const run = (args: string[], input = '') =>
    spawnSync(process.execPath, args, {
      cwd: root,
      encoding: 'utf8',
      input,
      env: { ...process.env, CLAUDE_PROJECT_DIR: root, CLAUDE_CODE_SESSION_ID: SESSION, TMPDIR: temp, TEMP: temp, TMP: temp },
    });
  run([resolve('dist/bin.js'), 'init', '--yes']);
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'x');

  const cli = (...args: string[]) => run(['.crewloop/runtime/cli.js', ...args]).stdout;
  const agent = (name: string, report: string) =>
    run(
      ['.crewloop/runtime/hook.js'],
      JSON.stringify({
        session_id: SESSION,
        cwd: root,
        hook_event_name: 'SubagentStop',
        agent_type: `crewloop-${name}`,
        agent_id: name,
        last_assistant_message: report,
      }),
    );
  const state = () => {
    const [id] = readdirSync(join(root, '.crewloop/runs')).filter((n) => !n.startsWith('.'));
    return JSON.parse(readFileSync(join(root, '.crewloop/runs', id!, 'state.json'), 'utf8'));
  };
  /** Takes a started run to the point where `finish` is next. */
  const work = (changes: Record<string, string>) => {
    write(root, changes);
    agent('worker', 'STATUS: done');
    cli('gate');
    agent('tester', '{"verdict": "pass", "failures": []}');
  };
  return { repo, root, temp, cli, state, work };
}

test('a fix whose test also passes without it is sent back, and shown by stats', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  t.work({ 'code.js': FIXED, 'test/new.cjs': WEAK });
  const out = t.cli('finish');
  expect(out).toContain('The changed tests also pass without the fix (test/new.cjs)');
  expect(out).toContain('Resume the same worker');
  expect(t.state()).toMatchObject({ status: 'active', retries: 1, awaitingFix: true, caught: [{ stage: 'proof' }] });
  const stats = spawnSync(process.execPath, [resolve('dist/bin.js'), 'stats'], { cwd: t.root, encoding: 'utf8' });
  expect(stats.stdout).toContain('proof: The changed tests also pass');
});

test('a fix without a new test is sent back, in the full tier only with --fix', () => {
  const t = setup();
  t.cli('start', 'full', 'demo', '--fix');
  write(t.root, { 'code.js': FIXED });
  expect(t.state().fix).toBe(true);
  t.work({});
  const evaluator = JSON.stringify({ criteria: 90, correctness: 90, quality: 90, security: 90, unmet: [], critical: [] });
  spawnSync(process.execPath, ['.crewloop/runtime/hook.js'], {
    cwd: t.root,
    input: JSON.stringify({ session_id: SESSION, cwd: t.root, hook_event_name: 'SubagentStop', agent_type: 'crewloop-evaluator', last_assistant_message: evaluator }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: t.root },
  });
  expect(t.cli('finish')).toContain('No test was added or changed');
});

test('a fix whose test fails without it finishes, leaving the tree, index and refs alone', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  t.work({ 'code.js': FIXED, 'test/new.cjs': REAL });
  rmSync(join(t.root, 'test/old.cjs'));
  // Committed, staged, unstaged and untracked work at once.
  git(t.repo, 'add', 'code.js');
  git(t.repo, 'commit', '-qm', 'fix');
  write(t.root, { 'staged.txt': 'staged\n' });
  git(t.repo, 'add', 'staged.txt');
  write(t.root, { 'staged.txt': 'then edited\n' });
  t.cli('gate');
  spawnSync(process.execPath, ['.crewloop/runtime/hook.js'], {
    cwd: t.root,
    input: JSON.stringify({ session_id: SESSION, cwd: t.root, hook_event_name: 'SubagentStop', agent_type: 'crewloop-tester', last_assistant_message: '{"verdict": "pass", "failures": []}' }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: t.root },
  });
  const snapshot = () => ({
    status: git(t.repo, 'status', '--porcelain', '-uall', '--', '.', ':(exclude).crewloop'),
    refs: git(t.repo, 'for-each-ref') + git(t.repo, 'rev-parse', 'HEAD'),
    index: readFileSync(join(t.repo, '.git/index')).toString('base64'),
    code: readFileSync(join(t.root, 'code.js'), 'utf8'),
  });
  git(t.repo, 'status');
  const before = snapshot();
  const out = t.cli('finish');
  expect(out).toContain('Fix proven');
  expect(out).toContain('Run complete: small tier, 0 retries');
  expect(snapshot()).toEqual(before);
  expect(leftovers(t.temp)).toEqual([]);
  expect(existsSync(join(t.root, 'node_modules/dep/index.js'))).toBe(true);
});

test('a trivial run needs no proof, even with --fix', () => {
  const t = setup();
  t.cli('start', 'trivial', 'demo', '--fix');
  write(t.root, { 'code.js': FIXED });
  expect(t.cli('finish')).toContain('Run complete');
  expect(t.state().caught).toBeUndefined();
});

test('works for a project in a subfolder, with dependencies at the repository root', () => {
  const t = setup('packages/app');
  renameSync(join(t.root, 'node_modules'), join(t.repo, 'node_modules'));
  t.cli('start', 'small', 'demo');
  t.work({ 'code.js': FIXED, 'test/new.cjs': REAL });
  expect(t.cli('finish')).toContain('Fix proven');
  expect(leftovers(t.temp)).toEqual([]);
  expect(existsSync(join(t.repo, 'node_modules/dep/index.js'))).toBe(true);
});

test('finishes and says why when the tests already fail on the old code', () => {
  const t = setup('', { 'test/old.cjs': "process.exit(require('fs').existsSync('fixed') ? 0 : 1);\n" });
  t.cli('start', 'small', 'demo');
  // The check was failing at the start, then passes, so only the control run can tell.
  t.work({ 'code.js': FIXED, fixed: '' });
  write(t.root, { 'test/new.cjs': WEAK });
  t.work({});
  const out = t.cli('finish');
  expect(out).toContain('No proof of the fix: the tests fail on the old code even without the new ones.');
  expect(out).toContain('Run complete');
  expect(out).toContain('Minor issues not fixed:\n- No proof of the fix');
});

test('finishes and says why without Git or a test command', () => {
  for (const [why, take] of [
    ['the run has no Git starting point', (root: string) => rmSync(join(root, '.git'), { recursive: true, force: true })],
    ['no test command is configured', (root: string) => {
      const path = join(root, '.crewloop/config.json');
      const config = JSON.parse(readFileSync(path, 'utf8'));
      writeFileSync(path, JSON.stringify({ ...config, commands: {} }));
    }],
  ] as const) {
    const t = setup();
    take(t.root);
    t.cli('start', 'small', 'demo');
    t.work({ 'code.js': FIXED });
    const out = t.cli('finish');
    expect(out).toContain(`No proof of the fix: ${why}.`);
    expect(out).toContain('Run complete');
  }
});

test('running out of time or failing to export is inconclusive', () => {
  const root = project({ 'code.js': BROKEN });
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'x');
  const base = startingPoint(root);
  write(root, { 'slow.test.js': '' });
  expect(prove(root, base, 'node -v', 0)).toEqual({ kind: 'inconclusive', why: 'the tests on the old code did not finish' });
  expect(prove(root, '0'.repeat(40), 'node -v', 60_000)).toEqual({ kind: 'inconclusive', why: 'the old code could not be exported' });
});

test('prove --skip needs a reason, and frees a run sent back by the proof', () => {
  const t = setup();
  t.cli('start', 'small', 'demo');
  expect(t.cli('prove', '--skip')).toContain('Usage: prove --skip');
  t.work({ 'code.js': FIXED });
  t.cli('finish');
  expect(t.cli('prove', '--skip', 'only the layout changed')).toContain('Run: node .crewloop/runtime/cli.js gate');
  t.work({});
  const out = t.cli('finish');
  expect(out).toContain('Proof of the fix skipped: only the layout changed');
  expect(out).toContain('Run complete: small tier, 1 retries');
});

// `npm ci` in a test script does this: it empties node_modules before installing.
test('a test command that reinstalls dependencies does not empty the real folder', () => {
  const root = project({ '.gitignore': 'node_modules/\n' });
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'x');
  const base = startingPoint(root);
  write(root, {
    'node_modules/dep/index.js': FIXED,
    'test/new.cjs': '',
  });
  const empty = `node -e "const fs=require('fs');for(const f of fs.readdirSync('node_modules'))fs.rmSync('node_modules/'+f,{recursive:true,force:true})"`;
  prove(root, base, empty, 60_000);
  expect(existsSync(join(root, 'node_modules/dep/index.js'))).toBe(true);
});

test('links that name the project by absolute path are pointed into the old copy', () => {
  const root = project({ '.gitignore': 'node_modules/\n', 'lib/value.txt': 'old' });
  const outside = project({ 'kept.txt': 'x' });
  mkdirSync(join(root, 'node_modules'));
  symlinkSync(join(root, 'lib'), join(root, 'node_modules/workspace'), 'junction');
  symlinkSync(join(root, 'lib'), join(root, 'committed'), 'junction');
  symlinkSync(outside, join(root, 'node_modules/outside'), 'junction');
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'x');
  const base = startingPoint(root);
  write(root, { 'test/new.cjs': '' });
  const overwrite = `node -e "const fs=require('fs');for(const f of ['node_modules/workspace','committed'])if(fs.existsSync(f))fs.writeFileSync(f+'/value.txt','changed')"`;
  // The command passes either way, so this shows that both runs happened.
  expect(prove(root, base, overwrite, 60_000)).toMatchObject({ kind: 'failed' });
  expect(readFileSync(join(root, 'lib/value.txt'), 'utf8')).toBe('old');
  expect(existsSync(join(outside, 'kept.txt'))).toBe(true);
});

// Only a file system that ignores case can reach the project under another spelling.
test.skipIf(!existsSync(import.meta.filename.toUpperCase()))('links that spell the project path differently are pointed into the old copy', () => {
  const root = project({ 'lib/value.txt': 'old' });
  symlinkSync(join(dirname(root), basename(root).toUpperCase(), 'lib'), join(root, 'committed'), 'junction');
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'x');
  const base = startingPoint(root);
  write(root, { 'test/new.cjs': '' });
  expect(prove(root, base, `node -e "require('fs').writeFileSync('committed/value.txt','changed')"`, 60_000)).toMatchObject({ kind: 'failed' });
  expect(readFileSync(join(root, 'lib/value.txt'), 'utf8')).toBe('old');
});
