/** The Git steps of `crewloop auto`: a clean start, its own branch and one commit per task. */
import { spawnSync } from 'node:child_process';
import { git } from '../runtime/checks.js';
import { FOLDER } from './files.js';

function must(root: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) {
    const why = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim().slice(-1000);
    throw new Error(`git ${args[0]} failed: ${why}`);
  }
  return result.stdout;
}

export const isRepository = (root: string) => git(root, ['rev-parse', '--is-inside-work-tree'])?.trim() === 'true';

export const branch = (root: string) => git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])?.trim() ?? '';

/** Anything uncommitted, apart from our own folder. The flags override the user's Git config. */
export function dirty(root: string): boolean {
  const args = ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'];
  return must(root, [...args, '--', ':/', `:(exclude)${FOLDER}`]).trim() !== '';
}

/** Uncommitted work in the repository but outside the project folder. */
export const dirtyOutside = (root: string) =>
  must(root, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none', '--', ':/', ':(exclude).']).trim() !== '';

/** A name not yet taken, for a branch made today. */
export function newBranch(root: string): string {
  const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const name = `crewloop/auto-${today}`;
  let candidate = name;
  for (let n = 2; git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${candidate}`]) !== undefined; n++) {
    candidate = `${name}-${n}`;
  }
  return candidate;
}

export const createBranch = (root: string, name: string) => void must(root, ['checkout', '-q', '-b', name]);

export function subject(task: string): string {
  const text = task.replace(/\s+/g, ' ').trim();
  const typed = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore)(\([^)]*\))?!?: /.test(text);
  const type = /^fix\b/i.test(text) ? 'fix' : /^(document|docs)\b/i.test(text) ? 'docs' : 'feat';
  const full = typed ? text : `${type}: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
  return full.slice(0, 72).trimEnd();
}

/**
 * Commits everything in the project folder but our own. Never anything elsewhere in the repository,
 * even if staged. A task that changed nothing makes no commit.
 */
export function commit(root: string, task: string): boolean {
  const stage = () => {
    must(root, ['add', '-A', '--', '.']);
    must(root, ['reset', '-q', '--', FOLDER]);
  };
  stage();
  const staged = ['diff', '--cached', '--quiet', '--ignore-submodules=none', '--', '.'];
  if (spawnSync('git', staged, { cwd: root }).status === 0) return false;
  // Naming paths leaves out what is staged elsewhere, but a hook's re-staging then misses the real
  // index, so it is done only when needed.
  const names = (scope: string) => must(root, ['diff', '--cached', '--name-only', '--no-renames', '--ignore-submodules=none', scope]);
  const elsewhere = names('--no-relative').split('\n').length !== names('--relative').split('\n').length;
  must(root, ['commit', '-q', '-m', subject(task), ...(elsewhere ? ['--', '.', `:(exclude)${FOLDER}`] : [])]);
  if (elsewhere) stage();
  return true;
}
