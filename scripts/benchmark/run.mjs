// Compares a plain session, Crewloop with every agent on one model, and Crewloop's routing.
// Runs real sessions and uses your Claude allowance: 30 of them for everything.
//   node scripts/benchmark/run.mjs [--tasks typo,pagination] [--modes plain,routed] [--out results.jsonl]
// Run it again with the same --out to do only what is missing, such as after a usage limit.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TASKS } from './tasks.mjs';

const MODES = ['plain', 'one-model', 'routed'];
// Every mode plans on the same session model; only the agents differ.
const SESSION_MODEL = 'opus';

const option = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1];
};
const chosen = option('tasks')?.split(',');
const tasks = TASKS.filter((task) => !chosen || chosen.includes(task.name));
const modes = option('modes')?.split(',') ?? MODES;
const out = resolve(option('out', 'benchmark-results.jsonl'));
const claude = process.env.CLAUDE_BIN ?? 'claude';
const cli = resolve(dirname(fileURLToPath(import.meta.url)), '../../dist/bin.js');
// A nested session must not inherit this session's identity or settings.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CLAUDE|ANTHROPIC)/.test(key)));

function setup(task, mode) {
  const dir = mkdtempSync(join(tmpdir(), `crewloop-bench-${task.name}-${mode}-`));
  const files = { 'package.json': '{ "type": "module", "scripts": { "test": "node --test" } }\n', ...task.files };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const sh = (command, args) => {
    const result = spawnSync(command, args, { cwd: dir, env, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${result.stderr}`);
  };
  if (mode !== 'plain') {
    sh(process.execPath, [cli, 'init', '--yes']);
    if (mode === 'one-model') {
      for (const role of ['worker', 'tester', 'evaluator', 'finalRetry']) {
        sh(process.execPath, [cli, 'config', `models.${role}.model`, SESSION_MODEL]);
      }
    }
  }
  sh('git', ['init', '-q']);
  sh('git', ['add', '-A']);
  sh('git', ['-c', 'user.name=bench', '-c', 'user.email=bench@localhost', 'commit', '-qm', 'start']);
  return dir;
}

function accepted(task, dir) {
  const script = `
    import { TASKS } from ${JSON.stringify(new URL('tasks.mjs', import.meta.url).href)};
    import { pathToFileURL } from 'node:url';
    const load = (path) => import(pathToFileURL(${JSON.stringify(dir)} + '/' + path).href);
    await TASKS.find((t) => t.name === ${JSON.stringify(task.name)}).check(load);
    process.exit(0);`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000 });
  return result.status === 0;
}

function crewRun(dir) {
  try {
    const folder = join(dir, '.crewloop', 'runs');
    const id = readdirSync(folder).filter((name) => !name.startsWith('.')).sort().at(-1);
    const { tier, status, retries, score } = JSON.parse(readFileSync(join(folder, id, 'state.json'), 'utf8'));
    return { tier, status, retries, score };
  } catch {
    return undefined;
  }
}

function session(task, mode) {
  const dir = setup(task, mode);
  const prompt = mode === 'plain' ? task.prompt : `/crewloop ${task.prompt}`;
  const result = spawnSync(
    claude,
    ['-p', prompt, '--model', SESSION_MODEL, '--permission-mode', 'acceptEdits', '--setting-sources', 'project',
      '--strict-mcp-config', '--output-format', 'json', '--max-budget-usd', '3',
      '--allowedTools', 'Agent', 'SendMessage', 'Skill', 'Bash(node:*)', 'Bash(npm test:*)', 'Bash(git diff:*)', 'Bash(git status:*)'],
    { cwd: dir, env, encoding: 'utf8', timeout: 900_000, maxBuffer: 64 * 1024 * 1024, input: '' },
  );
  let final = {};
  try {
    final = JSON.parse(result.stdout);
  } catch {
    console.log(result.stderr?.slice(-500) || result.stdout?.slice(-500));
  }
  const usage = Object.values(final.modelUsage ?? {});
  const sum = (key) => usage.reduce((total, model) => total + (model[key] ?? 0), 0);
  // A session that hit a usage limit or an API error says nothing about the work.
  if (final.is_error !== false) throw new Error(`session did not run: ${final.result ?? result.error?.message ?? `exit ${result.status}`}`);
  return {
    task: task.name,
    tier: task.tier,
    mode,
    accepted: accepted(task, dir),
    ended: final.subtype ?? `exit ${result.status}`,
    cost: final.total_cost_usd,
    input: sum('inputTokens') + sum('cacheCreationInputTokens') + sum('cacheReadInputTokens'),
    output: sum('outputTokens'),
    seconds: Math.round((final.duration_ms ?? 0) / 1000),
    run: mode === 'plain' ? undefined : crewRun(dir),
    dir,
  };
}

const read = () => {
  try {
    return readFileSync(out, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
};
const done = new Set(read().map((row) => `${row.task} ${row.mode}`));

sessions: for (const task of tasks) {
  for (const mode of modes) {
    if (done.has(`${task.name} ${mode}`)) continue;
    let row;
    try {
      row = session(task, mode);
    } catch (error) {
      console.log(`${task.name} ${mode}: ${error.message}\nStopping. Run again to continue.`);
      process.exitCode = 1;
      break sessions;
    }
    appendFileSync(out, JSON.stringify(row) + '\n');
    console.log(JSON.stringify({ ...row, dir: undefined }));
  }
}

// Cost per accepted task, so cheap failures don't look efficient.
const rows = read();
console.log('\nmode        accepted  cost USD  per accepted  tokens per accepted');
for (const mode of MODES) {
  const mine = rows.filter((row) => row.mode === mode);
  if (!mine.length) continue;
  const passed = mine.filter((row) => row.accepted).length;
  const cost = mine.reduce((total, row) => total + (row.cost ?? 0), 0);
  const tokens = mine.reduce((total, row) => total + row.input + row.output, 0);
  console.log(
    `${mode.padEnd(10)}  ${`${passed}/${mine.length}`.padStart(8)}  ${cost.toFixed(2).padStart(8)}  ${(passed ? (cost / passed).toFixed(2) : '-').padStart(12)}  ${passed ? Math.round(tokens / passed).toLocaleString('en-US') : '-'}`,
  );
}
