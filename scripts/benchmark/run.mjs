// Runs tasks through Claude Code in different setups and records what passed and what it cost.
// Runs real sessions and uses your Claude allowance.
//   node scripts/benchmark/run.mjs [--set small|hard] [--tasks typo,pagination] [--modes plain,routed]
//     [--repeats 1] [--max-5h 80] [--max-week 75] [--out results.jsonl]
// The small set compares a plain session, every agent on one model, and routing (30 sessions).
// The hard set compares a plain session, the solo tier and the full crew (15 sessions a round).
// Run it again with the same --out to do only what is missing, such as after a usage limit.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SETS = {
  small: { file: 'tasks.mjs', modes: ['plain', 'one-model', 'routed'] },
  hard: { file: 'tasks-hard.mjs', modes: ['plain', 'solo', 'full'] },
};
// Every mode plans on the same session model; only the agents differ.
const SESSION_MODEL = 'opus';

const option = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1];
};
const set = SETS[option('set', 'small')];
if (!set) throw new Error('--set must be small or hard');
const { TASKS } = await import(new URL(set.file, import.meta.url).href);
const MODES = set.modes;
const repeats = Number(option('repeats', 1));
// Shares of the usage limits at which no further session starts.
const limits = { five_hour: Number(option('max-5h', 80)) / 100, seven_day: Number(option('max-week', 75)) / 100 };
const chosen = option('tasks')?.split(',');
if (!Number.isInteger(repeats) || repeats < 1) throw new Error('--repeats must be a whole number above 0');
if (Object.values(limits).some((limit) => !(limit > 0 && limit <= 1))) throw new Error('--max-5h and --max-week must be from 1 to 100');
const tasks = TASKS.filter((task) => !chosen || chosen.includes(task.name));
const modes = option('modes')?.split(',') ?? MODES;
const out = resolve(option('out', `benchmark-results-${option('set', 'small')}.jsonl`));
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
    import { TASKS } from ${JSON.stringify(new URL(set.file, import.meta.url).href)};
    import { pathToFileURL } from 'node:url';
    const load = (path) => import(pathToFileURL(${JSON.stringify(dir)} + '/' + path).href);
    await TASKS.find((t) => t.name === ${JSON.stringify(task.name)}).check(load);
    process.exit(0);`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 30_000,
    // A fixed zone with clock changes, so work that depends on the machine's zone shows.
    env: { ...env, TZ: 'America/New_York' },
  });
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

/** The latest share of each usage limit a session reported. */
const used = {};

function session(task, mode) {
  const dir = setup(task, mode);
  const tier = mode === 'solo' || mode === 'full' ? `Use the ${mode} tier. ` : '';
  const prompt = mode === 'plain' ? task.prompt : `/crewloop ${tier}${task.prompt}`;
  const result = spawnSync(
    claude,
    ['-p', prompt, '--model', SESSION_MODEL, '--permission-mode', 'acceptEdits', '--setting-sources', 'project',
      '--strict-mcp-config', '--output-format', 'stream-json', '--verbose', '--max-budget-usd', '3',
      '--allowedTools', 'Agent', 'SendMessage', 'Skill', 'Bash(node:*)', 'Bash(npm test:*)', 'Bash(git diff:*)', 'Bash(git status:*)'],
    { cwd: dir, env, encoding: 'utf8', timeout: 900_000, maxBuffer: 64 * 1024 * 1024, input: '' },
  );
  let final = {};
  for (const line of (result.stdout ?? '').split('\n')) {
    try {
      const event = JSON.parse(line);
      if (event.type === 'result') final = event;
      for (const [window, { utilization }] of Object.entries(event.rate_limit_info?.unifiedWindows ?? {})) {
        used[window] = utilization;
      }
    } catch {
      // Not an event.
    }
  }
  if (final.type !== 'result') console.log(result.stderr?.slice(-500) || result.stdout?.slice(-500));
  const usage = Object.values(final.modelUsage ?? {});
  const sum = (key) => usage.reduce((total, model) => total + (model[key] ?? 0), 0);
  // A session that hit a usage limit or an API error says nothing about the work.
  // A session cut off by the time limit is a failure of that setup, not a reason to stop.
  const timedOut = result.error?.code === 'ETIMEDOUT';
  if (!timedOut && final.is_error !== false) throw new Error(`session did not run: ${final.result ?? result.error?.message ?? `exit ${result.status}`}`);
  return {
    task: task.name,
    tier: task.tier,
    mode,
    accepted: !timedOut && accepted(task, dir),
    ended: timedOut ? 'timed out' : (final.subtype ?? `exit ${result.status}`),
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
const done = new Set(read().map((row) => `${row.task} ${row.mode} ${row.repeat ?? 1}`));
const over = () => Object.entries(limits).find(([window, limit]) => (used[window] ?? 0) >= limit);

// One tiny session first, so a run already over a limit starts nothing.
const probe = spawnSync(claude, ['-p', 'Reply ok.', '--model', 'haiku', '--max-turns', '1', '--setting-sources', 'project',
  '--strict-mcp-config', '--output-format', 'stream-json', '--verbose'], { cwd: tmpdir(), env, encoding: 'utf8', timeout: 120_000, input: '' });
for (const line of (probe.stdout ?? '').split('\n')) {
  try {
    for (const [window, { utilization }] of Object.entries(JSON.parse(line).rate_limit_info?.unifiedWindows ?? {})) used[window] = utilization;
  } catch {
    // Not an event.
  }
}
if (!Object.keys(used).length) console.log('Usage can\'t be read, so the usage limits won\'t stop this run.');

// A whole round at a time, so stopping early still compares every setup.
sessions: for (let repeat = 1; repeat <= repeats; repeat++) {
  for (const task of tasks) {
    for (const mode of modes) {
      if (done.has(`${task.name} ${mode} ${repeat}`)) continue;
      const reached = over();
      if (reached) {
        console.log(`Stopping: ${reached[0]} usage is at ${Math.round(used[reached[0]] * 100)}%. Run again later to continue.`);
        break sessions;
      }
      let row;
      try {
        row = { ...session(task, mode), repeat };
      } catch (error) {
        console.log(`${task.name} ${mode}: ${error.message}\nStopping. Run again to continue.`);
        process.exitCode = 1;
        break sessions;
      }
      appendFileSync(out, JSON.stringify(row) + '\n');
      const usage = Object.entries(used).map(([window, share]) => `${window} ${Math.round(share * 100)}%`);
      console.log(JSON.stringify({ ...row, dir: undefined }), usage.join(', '));
    }
  }
}

// Cost per accepted task, so cheap failures don't look efficient.
// Only this set's rows, in case a file holds both.
const rows = read().filter((row) => TASKS.some((task) => task.name === row.task));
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
