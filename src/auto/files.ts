/** What `crewloop auto` keeps in .crewloop/auto/: the task list, state, handoff, controls and lock. */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkInside, readInside } from '../writer.js';

export const FOLDER = '.crewloop/auto';
export const TASKS = `${FOLDER}/tasks.md`;
export const HANDOFF = `${FOLDER}/handoff.md`;
const STATE = `${FOLDER}/state.json`;
const CONTROL = `${FOLDER}/control`;
const LOCK = `${FOLDER}/runner.json`;

export type Control = 'pause' | 'stop' | 'cancel';

export interface State {
  /** `running` with no runner alive means it crashed. */
  status: 'running' | 'paused' | 'stopped' | 'cancelled' | 'done';
  reason?: string;
  branch: string;
  done: string[];
  /** The task under way, and the Crewloop run doing it. */
  current?: { task: string; sessions: number; failures: number; session?: string; runId?: string };
  /** The last session's HANDOFF text. */
  note?: string;
  /** The context window Claude Code last reported. */
  window?: number;
  /** Hashes of the files in `PINNED`, as they were at the last approval. */
  pins?: Record<string, string>;
}

export function write(root: string, path: string, content: string): void {
  const target = checkInside(root, path);
  mkdirSync(join(root, FOLDER), { recursive: true });
  writeFileSync(`${target}.tmp`, content);
  renameSync(`${target}.tmp`, target);
}

export function readState(root: string): State | undefined {
  const text = readInside(root, STATE);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as State;
  } catch {
    throw new Error(`${STATE} is not valid JSON. Delete it to start over.`);
  }
}

export const saveState = (root: string, state: State) => write(root, STATE, JSON.stringify(state, null, 2) + '\n');

const ITEM = /^\s*[-*] \[([ xX])\] +(.*\S)/;

export function readTasks(root: string): { task: string; done: boolean }[] {
  return (readInside(root, TASKS) ?? '').split(/\r?\n/).flatMap((line) => {
    const found = ITEM.exec(line);
    return found ? [{ task: found[2]!, done: found[1] !== ' ' }] : [];
  });
}

/** Ticks the first open line for this task, leaving the rest of the user's file as it is. */
export function tick(root: string, task: string): void {
  const text = readInside(root, TASKS);
  if (text === undefined) return;
  const lines = text.split('\n');
  const at = lines.findIndex((line) => {
    const found = ITEM.exec(line);
    return found?.[1] === ' ' && found[2] === task;
  });
  if (at === -1) return;
  lines[at] = lines[at]!.replace('[ ]', '[x]');
  write(root, TASKS, lines.join('\n'));
}

const MAX_NOTE = 2000;
const SHOWN = 20;
const short = (text: string) => text.slice(0, 200);

/** Bounded however long the list or the sessions were. */
export function writeHandoff(root: string, state: State, next: string | undefined): string {
  const done = state.done.slice(-SHOWN).map((task) => `- ${short(task)}`);
  const text = [
    '# Handoff',
    `## Done\n${done.join('\n') || 'Nothing yet.'}`,
    `## Last session\n${state.note?.slice(0, MAX_NOTE) || 'No notes.'}`,
    `## Next\n${next ? short(next) : 'Nothing.'}`,
  ].join('\n\n');
  write(root, HANDOFF, `${text}\n`);
  return text;
}

/** Something unreadable there asks for nothing, and mustn't stop the runner's other checks. */
export function readControl(root: string): Control | undefined {
  try {
    const text = readInside(root, CONTROL)?.trim();
    return text === 'pause' || text === 'stop' || text === 'cancel' ? text : undefined;
  } catch {
    return undefined;
  }
}

/** Ours to replace, even if something made a folder of it. */
export const clearControl = (root: string) => rmSync(checkInside(root, CONTROL), { recursive: true, force: true });

export function sendControl(root: string, control: Control): void {
  if (readControl(root) === undefined) clearControl(root);
  write(root, CONTROL, `${control}\n`);
}

/** The runner, and the session it has running, so that one outliving it can be found. */
export interface Lock {
  pid: number;
  child?: { pid: number; started?: string };
}

export function readLock(root: string): Lock | undefined {
  try {
    return JSON.parse(readFileSync(checkInside(root, LOCK), 'utf8')) as Lock;
  } catch {
    return undefined;
  }
}

export function noteChild(root: string, child: Lock['child']): void {
  if (readLock(root)?.pid === process.pid) write(root, LOCK, JSON.stringify({ pid: process.pid, child }));
}

export const removeLock = (root: string) => rmSync(checkInside(root, LOCK), { force: true });

/** The process ID of the live runner, if there is one. */
export function runnerAlive(root: string): number | undefined {
  const pid = readLock(root)?.pid;
  if (pid === undefined || !Number.isInteger(pid) || pid <= 0) return undefined;
  try {
    process.kill(pid, 0);
    return pid;
  } catch (error) {
    // Alive, but another user's.
    return (error as NodeJS.ErrnoException).code === 'EPERM' ? -1 : undefined;
  }
}

/** Takes the runner lock, or throws if a runner holds it. Returns the release. */
export function lockRunner(root: string): () => void {
  const file = checkInside(root, LOCK);
  mkdirSync(join(root, FOLDER), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid }), { flag: 'wx' });
      return () => rmSync(file, { force: true });
    } catch (error) {
      if (attempt > 0 || runnerAlive(root) !== undefined) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        throw new Error('A runner is already working in this project. See crewloop auto status.', { cause: error });
      }
      // Left by a runner that crashed.
      rmSync(file, { force: true });
    }
  }
}

/** For commands that would replace or remove what a runner is working with. */
export function refuseWhileRunning(root: string): void {
  if (runnerAlive(root) === undefined) return;
  throw new Error(`A crewloop auto runner is working here. Pause or cancel it first: crewloop auto pause. If none is, delete ${LOCK}.`);
}

/** What decides which checks and hooks run and what a session may do. */
const PINNED = ['.crewloop/config.json', '.crewloop/runtime/', '.claude/settings.json', '.claude/settings.local.json'];

function digest(path: string): string {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) return 'absent';
  const hash = createHash('sha256');
  if (!stat.isDirectory()) hash.update(readFileSync(path));
  else for (const name of readdirSync(path).sort()) hash.update(`${name}\0${digest(join(path, name))}\0`);
  return hash.digest('hex').slice(0, 16);
}

export const pin = (root: string) => Object.fromEntries(PINNED.map((path) => [path, digest(join(root, path))]));

export const repinned = (before: Record<string, string>, now: Record<string, string>) =>
  PINNED.filter((path) => before[path] !== now[path]);
