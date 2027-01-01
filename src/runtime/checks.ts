/** The gate, the diff and the working-tree fingerprint. None of them change Git's index. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Snapshot } from './state.js';

/** Files Crewloop or the orchestrator writes during a run; editing them isn't a code change. */
const CODE_ONLY = ['--', '.', ':(exclude).crewloop', ':(exclude)decisions.md', ':(exclude)learning.md'];

export function git(root: string, args: string[], env?: Record<string, string>): string | undefined {
  const result = spawnSync('git', ['--no-optional-locks', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...env },
  });
  return result.status === 0 ? result.stdout : undefined;
}

/** What a run starts from: HEAD, or the empty tree before the first commit. Unset outside Git. */
export function startingPoint(root: string): string | undefined {
  if (git(root, ['rev-parse', '--is-inside-work-tree']) === undefined) return undefined;
  const head = git(root, ['rev-parse', '--verify', 'HEAD']) ?? git(root, ['hash-object', '-t', 'tree', '--stdin']);
  return head?.trim();
}

/** The run's starting commit, so work committed during a run is still compared. */
const since = (root: string, base?: string) =>
  base && git(root, ['rev-parse', '--verify', `${base}^{tree}`]) !== undefined ? base : startingPoint(root);

/** Submodules always count, whatever `diff.ignoreSubmodules` says. */
const DIFF = ['diff', '--ignore-submodules=none'];

const untracked = (root: string) =>
  (git(root, ['ls-files', '--others', '--exclude-standard', '-z', ...CODE_ONLY]) ?? '').split('\0').filter(Boolean);

/** What a path holds now, however Git currently records it. */
function content(root: string, path: string): string | Buffer {
  try {
    const file = join(root, path);
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) return `link ${readlinkSync(file)}`;
    if (stat.isDirectory()) {
      // A file replaced by a directory is gone, and what is inside is listed separately.
      if (!existsSync(join(file, '.git'))) return 'deleted';
      // A submodule or nested repository: its own state, which committing it here doesn't change.
      // Each changed file is hashed, as a further edit to one leaves its status the same.
      const status = git(file, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=none']) ?? '';
      const dirty = status.split('\0').filter(Boolean).map((line) => `${line}\0${hashOf(file, line.slice(3).replace(/\/$/, ''))}`);
      return `repo ${git(file, ['rev-parse', 'HEAD']) ?? ''}${dirty.join('\0')}`;
    }
    return Buffer.concat([Buffer.from(stat.mode & 0o100 ? 'executable ' : 'file '), readFileSync(file)]);
  } catch {
    return 'deleted';
  }
}

/** Code files changed, added or removed since the run started, relative to the project. */
export function changed(root: string, base?: string): string[] | undefined {
  const from = since(root, base);
  if (!from) return undefined;
  const names = git(root, [...DIFF, '--name-only', '-z', '--no-renames', '--relative', from, ...CODE_ONLY]);
  if (names === undefined) return undefined;
  // An untracked nested repository is listed as `dir/`, and as `dir` once committed.
  const paths = [...names.split('\0').filter(Boolean), ...untracked(root)].map((path) => path.replace(/\/$/, ''));
  return [...new Set(paths)].sort();
}

/** Changes whenever the code does, but not when it is only committed. Empty outside a Git repository. */
export function fingerprint(root: string, base?: string): string {
  const paths = changed(root, base);
  if (!paths) return '';
  const hash = createHash('sha256');
  for (const path of paths) {
    const data = content(root, path);
    // The length keeps one file's bytes from reading as the next entry.
    hash.update(`${path}\0${data.length}\0`).update(data);
  }
  return hash.digest('hex').slice(0, 16);
}

const hashOf = (root: string, path: string) => createHash('sha256').update(content(root, path)).digest('hex').slice(0, 16);

/** Unset outside Git. */
export function snapshot(root: string, base?: string): Snapshot | undefined {
  const paths = changed(root, base);
  return paths && Object.fromEntries(paths.map((path) => [path, hashOf(root, path)]));
}

/** Git lists a re-stamped but identical file when `diff.autoRefreshIndex` is off. */
function asAtBase(root: string, base: string, path: string): boolean {
  const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
  if (!stat?.isFile()) return false;
  const [mode, , oid] = git(root, ['ls-tree', base, '--', path])?.split(/\s/) ?? [];
  const sameMode = process.platform === 'win32' || mode === (stat.mode & 0o100 ? '100755' : '100644');
  return sameMode && git(root, ['hash-object', '--', path])?.trim() === oid;
}

/** The paths that no longer hold what they did at `before`, with what they hold now. */
export function differing(root: string, base: string | undefined, before: Snapshot): Snapshot {
  const now = changed(root, base);
  if (!now) return {};
  // A file put back to how the run started, or deleted, is no longer listed.
  const paths = [...new Set([...Object.keys(before), ...now])].sort();
  const from = since(root, base)!;
  const moved = ([path, hash]: string[]) => (path! in before ? before[path!] !== hash : !asAtBase(root, from, path!));
  return Object.fromEntries(paths.map((path) => [path, hashOf(root, path)]).filter(moved));
}

/** A note goes first, where the tester and evaluator will see it. */
export function writeDiff(root: string, target: string, base?: string, note?: string): void {
  const from = since(root, base);
  const diff = from ? git(root, [...DIFF, from, ...CODE_ONLY]) : undefined;
  const text =
    diff === undefined
      ? 'Not a Git repository. See the FILES lines in the worker reports.\n'
      : `${diff}\nNew files (read them directly):\n${untracked(root).join('\n') || 'none'}\n`;
  writeFileSync(target, note ? `${note}\n\n${text}` : text);
}

/** The shell's codes for a command it couldn't start: not executable or not found, on POSIX and Windows. */
const NOT_STARTED = [126, 127, 9009];

/** cmd.exe exits 1 for an unknown command, so on Windows only its message tells. */
export function notStarted(status: number, stderr: string, platform: NodeJS.Platform): boolean {
  return NOT_STARTED.includes(status) || (platform === 'win32' && stderr.includes('is not recognized as an internal or external command'));
}

export interface Failed {
  name: string;
  report: string;
  /** It ran to the end and exited non-zero, rather than timing out or never starting. */
  completed: boolean;
}

export const BUDGET = 540_000;

/**
 * Runs the configured commands until `goOn` declines a failure. They share one time budget, kept under
 * the 10 minute tool timeout so that a slow gate reports a failure instead of being killed.
 */
export function runChecks(
  root: string,
  commands: Record<string, string>,
  budget = BUDGET,
  goOn: (failed: Failed) => boolean = () => true,
): { ran: string[]; passed: string[]; failed: Failed[] } {
  const ran: string[] = [];
  const passed: string[] = [];
  const failed: Failed[] = [];
  const deadline = Date.now() + budget;
  for (const name of new Set(['typecheck', 'lint', 'test', ...Object.keys(commands)])) {
    const command = commands[name];
    if (!command) continue;
    const timeout = deadline - Date.now();
    // spawnSync reads 0 as no timeout.
    if (timeout <= 0) {
      failed.push({ name, completed: false, report: `${name} failed (${command}):\nNot run: the gate's time budget ran out.` });
      break;
    }
    ran.push(name);
    const result = spawnSync(command, {
      cwd: root,
      shell: true,
      encoding: 'utf8',
      timeout,
      // SIGTERM can be ignored, which would overrun the budget.
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, CI: 'true', FORCE_COLOR: '0' },
    });
    // A check that traps the timeout signal can still exit 0.
    if (!result.error && result.status === 0) {
      passed.push(name);
      continue;
    }
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n');
    const why = result.error ? `\n${result.error.message}` : '';
    const failure = {
      name,
      report: `${name} failed (${command}):\n${output.slice(-40).join('\n').slice(-4000)}${why}`,
      completed: !result.error && result.status !== null && !notStarted(result.status, result.stderr, process.platform),
    };
    failed.push(failure);
    if (!goOn(failure)) break;
  }
  return { ran, passed, failed };
}

/**
 * Stops at the first failure, except in a check that already failed before the run (`baseline`)
 * and still runs to the end. Those are listed in `excused`.
 */
export function runGate(
  root: string,
  commands: Record<string, string>,
  budget?: number,
  baseline: string[] = [],
): { failure?: string; ran: string[]; passed: string[]; excused: string[] } {
  const excusable = (f: Failed) => f.completed && baseline.includes(f.name);
  const { ran, passed, failed } = runChecks(root, commands, budget, excusable);
  return {
    ran,
    passed,
    excused: failed.filter(excusable).map((f) => f.name),
    failure: failed.find((f) => !excusable(f))?.report,
  };
}
