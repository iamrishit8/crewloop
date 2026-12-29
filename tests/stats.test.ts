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

test('says so when the transcript is not on this computer', () => {
  const root = setup({}, run({ session: '../../etc' }), run({ id: 'two', session: '' }));
  expect(format(collect(root))).toContain('No transcript for this run');
  expect(format([])).toContain('No runs yet');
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
