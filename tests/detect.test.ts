import { expect, test } from 'vitest';
import { detect } from '../src/detect.js';
import { project } from './helpers.js';

const manifest = (value: object) => JSON.stringify(value);

test('finds nothing in an empty project', () => {
  expect(detect(project())).toEqual({ stacks: [], commands: { test: '', lint: '', typecheck: '' } });
});

test('reads Node scripts and the package manager', () => {
  const root = project({
    'package.json': manifest({ scripts: { test: 'vitest', 'type-check': 'tsc' } }),
    'pnpm-lock.yaml': '',
  });
  expect(detect(root).commands).toEqual({
    test: 'pnpm run test',
    lint: '',
    typecheck: 'pnpm run type-check',
  });
});

test("ignores npm's placeholder test script and a broken manifest", () => {
  const placeholder = 'echo "Error: no test specified" && exit 1';
  expect(detect(project({ 'package.json': manifest({ scripts: { test: placeholder } }) })).commands.test).toBe('');
  expect(detect(project({ 'package.json': '{' })).commands.test).toBe('');
});

test('reads Python tools and combines mixed stacks', () => {
  const root = project({
    'pyproject.toml': '[tool.ruff]\n[tool.pytest.ini_options]\n',
    'uv.lock': '',
    'go.mod': 'module x',
  });
  expect(detect(root)).toEqual({
    stacks: ['Python', 'Go'],
    commands: {
      test: 'uv run pytest -q && go test ./...',
      lint: 'uv run ruff check . && go vet ./...',
      typecheck: '',
    },
  });
});
