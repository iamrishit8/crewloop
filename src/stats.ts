/**
 * `crewloop stats`: what each run caught, and tokens by run, agent and model, read from Claude Code's
 * transcripts. Their format is internal to Claude Code, so anything unexpected is skipped, not trusted.
 */
import { allRuns, type Caught, type Run } from './runtime/state.js';
import { MAIN, runCalls, type Call, type Row, type Tokens } from './runtime/tokens.js';

export type { Row, Tokens };

export interface StatsOptions {
  last?: string;
  all?: boolean;
  json?: boolean;
}

export interface RunStats {
  id: string;
  tier: string;
  status: string;
  retries: number;
  score?: number;
  caught: Caught[];
  /** Minor issues left unfixed. */
  notes: string[];
  /** Checks that failed when the run started and haven't passed since. */
  baseline: string[];
  /** Empty when this computer has no transcript for the run. */
  rows: Row[];
}

export function stats(root: string, options: StatsOptions = {}): void {
  const count = Number(options.last ?? 5);
  if (!Number.isInteger(count) || count < 1) throw new Error('--last must be a whole number above 0.');
  const runs = collect(root, options.all ? Infinity : count);
  if (options.json) console.log(JSON.stringify(runs, null, 2));
  else console.log(format(runs));
}

/** The newest runs, oldest first. */
export function collect(root: string, count = Infinity): RunStats[] {
  const every = allRuns(root);
  const sessions = new Map<string, Call[]>();
  return every
    .slice(0, count)
    .reverse()
    .map((run) => {
      const end = run.ended ?? nextStart(every, run);
      const inside = runCalls(run, end, sessions);
      const { id, tier, status, retries, score } = run;
      return { id, tier, status, retries, score, ...history(run), rows: group(inside) };
    });
}

const STAGES = ['gate', 'test', 'evaluate', 'proof'] as const;

/** State files are data from the project folder, so no field is trusted to have its shape. */
function history({ caught, notes, baseline }: Run): Pick<RunStats, 'caught' | 'notes' | 'baseline'> {
  const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  // Control characters could drive the terminal.
  const strings = (value: unknown) =>
    array(value)
      .flatMap((item) => (typeof item === 'string' ? [item.replace(/[^\P{Cc}\n\t]/gu, '')] : []))
      .filter((item) => item.trim());
  return {
    caught: array(caught).flatMap((item) => {
      const { stage, failures } = (item ?? {}) as Partial<Caught>;
      return stage && STAGES.includes(stage) ? [{ stage, failures: strings(failures) }] : [];
    }),
    notes: [...strings(notes?.test), ...strings(notes?.evaluate)],
    baseline: strings(baseline),
  };
}

/** Runs recorded before `ended` existed last until the next one starts in that chat. */
function nextStart(runs: Run[], run: Run): number {
  // A resumed run has been in this chat only since it left the last one.
  const since = run.earlier?.at(-1)?.until ?? run.created;
  const later = runs.filter((r) => r.session === run.session && r.created > since);
  return Math.min(...later.map((r) => r.created - 1), Infinity);
}

export function group(calls: Row[]): Row[] {
  const rows = new Map<string, Row>();
  for (const call of calls) {
    const key = `${call.agent}\n${call.model}`;
    const row = rows.get(key);
    if (!row) rows.set(key, { ...pick(call), agent: call.agent, model: call.model });
    else add(row, call);
  }
  // The session first, then the agents by name.
  return [...rows.values()].sort(
    (a, b) => Number(b.agent === MAIN) - Number(a.agent === MAIN) || a.agent.localeCompare(b.agent) || a.model.localeCompare(b.model),
  );
}

const pick = ({ calls, input, cacheWrite, cacheRead, output }: Tokens): Tokens => ({ calls, input, cacheWrite, cacheRead, output });

function add(total: Tokens, more: Tokens): void {
  total.calls += more.calls;
  total.input += more.input;
  total.cacheWrite += more.cacheWrite;
  total.cacheRead += more.cacheRead;
  total.output += more.output;
}

const firstLine = (text: string) => {
  const line = text.trim().split('\n')[0]!;
  return line.length > 100 ? `${line.slice(0, 97)}...` : line;
};

function findings({ caught, notes, baseline }: RunStats): string[] {
  return [
    ...caught.map((c) => `  ${c.stage}: ${c.failures.map(firstLine).join('; ')}`),
    ...notes.map((note) => `  minor: ${firstLine(note)}`),
    ...(baseline.length ? [`  still failing from the start: ${baseline.map(firstLine).join(', ')}`] : []),
  ];
}

const HEADINGS = ['agent', 'model', 'calls', 'input', 'cache write', 'cache read', 'output'];

export function format(runs: RunStats[]): string {
  if (!runs.length) return 'No runs yet. Start one with /crewloop in Claude Code.';
  const cells = (row: Row) => [
    row.agent,
    row.model,
    ...[row.calls, row.input, row.cacheWrite, row.cacheRead, row.output].map((n) => n.toLocaleString('en-US')),
  ];
  const table = (rows: Row[]) => {
    const total: Row = { agent: 'total', model: '', calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
    for (const row of rows) add(total, row);
    const lines = [HEADINGS, ...rows.map(cells), cells(total)];
    const widths = HEADINGS.map((_, i) => Math.max(...lines.map((line) => line[i]!.length)));
    return lines
      .map((line) => '  ' + line.map((cell, i) => (i < 2 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))).join('  '))
      .join('\n');
  };

  const sections = runs.map((run) => {
    const score = run.score === undefined ? '' : `, score ${run.score}`;
    const title = `${run.id}  ${run.tier}, ${run.status}, retries ${run.retries}${score}`;
    const tokens = run.rows.length ? table(run.rows) : '  No transcript for this run on this computer.';
    return [title.replace(/\p{Cc}/gu, ''), tokens, ...findings(run)].join('\n');
  });
  const all = group(runs.flatMap((run) => run.rows));
  if (runs.length > 1 && all.length) sections.push(`All ${runs.length} runs shown\n${table(all)}`);
  const catches = runs.flatMap((run) => run.caught);
  const totals = STAGES.map((stage) => [stage, catches.filter((c) => c.stage === stage).length] as const)
    .filter(([, n]) => n)
    .map(([stage, n]) => `${stage} ${n}`);
  if (runs.length > 1 && totals.length) sections.push(`Caught in all ${runs.length} runs: ${totals.join(', ')}`);
  return sections.join('\n\n');
}
