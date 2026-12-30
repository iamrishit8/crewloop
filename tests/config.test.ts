import { expect, test } from 'vitest';
import { defaultConfig, parseConfig, PROFILE_MODELS } from '../src/config.js';

const fallback = defaultConfig({ test: 'npm run test', lint: '', typecheck: '' });
const parse = (value: unknown) => parseConfig(JSON.stringify(value), fallback);

test('fills gaps from defaults and keeps unknown fields', () => {
  const config = parse({ version: 1, workers: 2, mine: true, commands: { lint: 'x' } });
  expect(config.workers).toBe(2);
  expect(config.commands).toEqual({ test: 'npm run test', lint: 'x', typecheck: '' });
  expect(config).toHaveProperty('mine', true);
});

test("takes models from the saved profile unless they're overridden", () => {
  const config = parse({ profile: 'quality', models: { tester: { model: 'haiku', effort: 'low' } } });
  expect(config.models.worker).toEqual(PROFILE_MODELS.quality.worker);
  expect(config.models.tester.model).toBe('haiku');
});

test.each([
  { workers: 9 },
  { tokenBudget: -1 },
  { tokenBudget: 1.5 },
  { tokenBudget: '1000' },
  { passScore: '80' },
  { profile: 'cheap' },
  { version: 2 },
  { commands: { test: 'a\nb' } },
  { commands: { 'e2e tests': 'x' } },
  { models: { worker: { model: 'sonnet\ntools: Bash', effort: 'low' } } },
])('rejects %j', (value) => {
  expect(() => parse(value)).toThrow('config.json');
});
