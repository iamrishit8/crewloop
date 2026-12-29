/** Finds a project's stack and check commands from its manifest files. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Commands } from './config.js';

export interface Detection {
  stacks: string[];
  commands: Commands;
}

export function detect(root: string): Detection {
  const found = [node(root), python(root), go(root), rust(root)].filter((d) => d !== undefined);
  const commands: Commands = { test: '', lint: '', typecheck: '' };
  // In a mixed project, run every stack's check.
  for (const key of ['test', 'lint', 'typecheck'] as const) {
    commands[key] = found.map((d) => d.commands[key]).filter(Boolean).join(' && ');
  }
  return { stacks: found.flatMap((d) => d.stacks), commands };
}

function read(root: string, file: string): string | undefined {
  const path = join(root, file);
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

function node(root: string): Detection | undefined {
  const text = read(root, 'package.json');
  if (text === undefined) return undefined;
  let manifest: { scripts?: Record<string, string>; packageManager?: string } = {};
  try {
    manifest = JSON.parse(text) ?? {};
  } catch {
    // A broken manifest means no commands, which the user can fill in.
  }
  const manager = packageManager(root, manifest.packageManager);
  const scripts = manifest.scripts ?? {};
  const run = (...names: string[]) => {
    const name = names.find((n) => scripts[n] && !scripts[n].includes('no test specified'));
    return name ? `${manager} run ${name}` : '';
  };
  return {
    stacks: [`Node (${manager})`],
    commands: {
      test: run('test'),
      lint: run('lint'),
      typecheck: run('typecheck', 'type-check', 'check-types'),
    },
  };
}

function packageManager(root: string, declared?: string): string {
  const name = declared?.split('@')[0];
  if (name && ['npm', 'pnpm', 'yarn', 'bun'].includes(name)) return name;
  const locks = { 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'bun.lock': 'bun', 'bun.lockb': 'bun' };
  return Object.entries(locks).find(([file]) => existsSync(join(root, file)))?.[1] ?? 'npm';
}

function python(root: string): Detection | undefined {
  const text = [read(root, 'pyproject.toml'), read(root, 'requirements.txt'), read(root, 'requirements-dev.txt')]
    .filter((t) => t !== undefined)
    .join('\n');
  if (!text) return undefined;
  const prefix = existsSync(join(root, 'uv.lock'))
    ? 'uv run '
    : existsSync(join(root, 'poetry.lock'))
      ? 'poetry run '
      : '';
  const tool = (name: string, command: string) =>
    new RegExp(`\\b${name}\\b`).test(text) ? prefix + command : '';
  return {
    stacks: ['Python'],
    commands: {
      test: tool('pytest', 'pytest -q'),
      lint: tool('ruff', 'ruff check .'),
      typecheck: tool('mypy', 'mypy .'),
    },
  };
}

function go(root: string): Detection | undefined {
  if (!existsSync(join(root, 'go.mod'))) return undefined;
  return { stacks: ['Go'], commands: { test: 'go test ./...', lint: 'go vet ./...', typecheck: '' } };
}

function rust(root: string): Detection | undefined {
  if (!existsSync(join(root, 'Cargo.toml'))) return undefined;
  return {
    stacks: ['Rust'],
    commands: { test: 'cargo test', lint: 'cargo clippy', typecheck: 'cargo check' },
  };
}
