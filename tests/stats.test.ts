import { afterEach, expect, test, vi } from 'vitest';
import { collect, format } from '../src/stats.js';
import { save, type Run } from '../src/runtime/state.js';
import { project } from './helpers.js';

afterEach(() => vi.unstubAllEnvs());

const run = (extra: Partial<Run>): Run => ({
  id: 'one', tier: 'small', status: 'done', session: 's1', created: 1000, ended: 5000,
  retries: 0, passed: {}, failures: [], awaitingFix: false, stalls: 0, rejected: {}, ...extra,
});

const reply = (id: string, ms: number, output: number, model = 'sonnet') =>
  JSON.stringify({
    type: 'assistant',
    timestamp: new Date(ms).toISOString(),
    message: { id, model, usage: { input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 100, output_tokens: output } },
  });

function setup(files: Record<string, string>, ...runs: Run[]) {
  const config = project(files);
  vi.stubEnv('CLAUDE_CONFIG_DIR', config);
  const root = project();
  for (const item of runs) save(root, item);
  return root;
}

test('counts each reply once, by agent and model, within the run', () => {
  const root = setup(
    {
      'projects/any-name/s1.jsonl': [
        reply('before', 500, 999),
        reply('a', 2000, 1),
        reply('a', 2001, 7),
        'not json',
        reply('made-up', 2500, 999, '<synthetic>'),
        reply('after', 9000, 999),
      ].join('\n'),
      'projects/any-name/s1/subagents/agent-x.jsonl': reply('b', 3000, 20, 'opus'),
      'projects/any-name/s1/subagents/agent-x.meta.json': '{"agentType":"crewloop-worker"}',
    },
    run({}),
  );

  const [result] = collect(root);
  expect(result!.rows).toEqual([
    { agent: 'orchestrator', model: 'sonnet', calls: 1, input: 2, cacheWrite: 10, cacheRead: 100, output: 7 },
    { agent: 'crewloop-worker', model: 'opus', calls: 1, input: 2, cacheWrite: 10, cacheRead: 100, output: 20 },
  ]);
  expect(format([result!])).toContain('crewloop-worker');
});

test('a run without an end stops where the next one in that chat starts', () => {
  const root = setup(
    { 'projects/p/s1.jsonl': [reply('a', 2000, 1), reply('b', 7000, 2)].join('\n') },
    run({ status: 'active', ended: undefined }),
    run({ id: 'two', created: 6000, ended: 8000 }),
  );
  expect(collect(root).map((r) => r.rows[0]?.output)).toEqual([1, 2]);
  expect(collect(root, 1).map((r) => r.id)).toEqual(['two']);
});

test('a run resumed in a chat that started another run keeps counting there', () => {
  const root = setup(
    { 'projects/p/s1.jsonl': reply('a', 2000, 1), 'projects/p/s2.jsonl': reply('b', 8000, 2) },
    run({ session: 's2', status: 'active', ended: undefined, earlier: [{ session: 's1', until: 7000 }] }),
    run({ id: 'two', session: 's2', created: 3000, ended: 4000 }),
  );
  expect(collect(root).find((r) => r.id === 'one')!.rows[0]?.output).toBe(3);
});

test('says so when the transcript is not on this computer', () => {
  const root = setup({}, run({ session: '../../etc' }), run({ id: 'two', session: '' }));
  expect(format(collect(root))).toContain('No transcript for this run');
  expect(format([])).toContain('No runs yet');
});

test('shows what each run caught, with totals over several', () => {
  const root = setup(
    {},
    run({
      caught: [
        { stage: 'gate', failures: ['test failed (npm test):\nlong output'] },
        { stage: 'test', failures: ['\u001b[2Jwipes the screen', 'x'.repeat(200)] },
      ],
      notes: { test: ['', 'untidy name'], evaluate: ['no docs'] },
      baseline: ['lint'],
    }),
    run({ id: 'two', created: 6000, caught: [{ stage: 'gate', failures: ['lint failed'] }] }),
  );
  const text = format(collect(root));
  expect(text).toContain('  gate: test failed (npm test):\n  test: [2Jwipes the screen; ' + 'x'.repeat(97) + '...\n');
  expect(text).toContain('  minor: untidy name\n  minor: no docs\n  still failing from the start: lint');
  expect(text).toContain('Caught in all 2 runs: gate 2, test 1');
  expect(text).not.toContain('long output');
  expect(text).not.toContain('\u001b');
  expect(format(collect(root, 1))).not.toContain('Caught in all');
  expect(collect(root)[0]).toMatchObject({ notes: ['untidy name', 'no docs'], baseline: ['lint'] });
});

test('adds nothing for runs without history, or with fields of the wrong shape', () => {
  const broken = { caught: [null, 7, { stage: 'other' }], notes: { test: 'x' }, baseline: 'lint' } as unknown as Partial<Run>;
  const root = setup({}, run({}), run({ id: 'two', ...broken }), run({ id: 'three', caught: {} as never, notes: null as never }));
  const text = format(collect(root));
  expect(text).not.toMatch(/gate|minor|failing|Caught/);
});

test('stamps the end of a run once', () => {
  const root = setup({}, run({ ended: undefined, status: 'active' }));
  const open = run({ ended: undefined, status: 'active' });
  save(root, open);
  expect(open.ended).toBeUndefined();
  save(root, Object.assign(open, { status: 'cancelled' as const }));
  const first = open.ended;
  expect(first).toBeGreaterThan(0);
  save(root, open);
  expect(open.ended).toBe(first);
});
