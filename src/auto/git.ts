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

/** Commits everything but our own folder. A task that changed nothing makes no commit. */
export function commit(root: string, task: string): boolean {
  must(root, ['add', '-A', '--', ':/']);
  must(root, ['reset', '-q', '--', FOLDER]);
  if (spawnSync('git', ['diff', '--cached', '--quiet', '--ignore-submodules=none'], { cwd: root }).status === 0) return false;
  must(root, ['commit', '-q', '-m', subject(task)]);
  return true;
}
