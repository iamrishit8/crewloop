/**
 * Run state on disk. This folder is copied into users' projects, so it may import
 * only Node built-ins and its own files.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Tier = 'trivial' | 'small' | 'solo' | 'full';
export type Stage = 'build' | 'gate' | 'test' | 'evaluate';
export type Status = 'active' | 'paused' | 'done' | 'escalated' | 'cancelled';

/** Changed paths, each with a hash of what it held. */
export type Snapshot = Record<string, string>;

export interface Caught {
  stage: Exclude<Stage, 'build'> | 'proof';
  failures: string[];
}

export interface Run {
  id: string;
  tier: Tier;
  /** A solo or full-tier bug fix, which needs proof like a small one. */
  fix?: boolean;
  /** Why this run needs no proof of its fix. */
  skipProof?: string;
  status: Status;
  session: string;
  /** Chats the run was resumed from, each with when it left, so their tokens still count. */
  earlier?: { session: string; until: number }[];
  created: number;
  /** When the run stopped being open, so its token use can be told apart from later chat. */
  ended?: number;
  retries: number;
  /** The commit the run started from. Unset outside Git, and in runs saved by 0.2.0. */
  base?: string;
  /** Checks that already failed when the run started, and haven't passed since. */
  baseline?: string[];
  /** Small and full runs: what was already changed when the run started, and the tester's tests since. */
  snapshot?: Snapshot;
  /** Files the checks create or change, which no part has to own. */
  exempt?: string[];
  /** Files that changed during one gate. Written again by a later one, they are exempt. */
  suspects?: string[];
  /** What was changed when each tester started, by agent ID. Swept once a gate or later tester took its tests. */
  testing?: Record<string, { files: Snapshot; swept?: boolean }>;
  /**
   * Agents that started in this run, by ID, each with the fingerprint it started on until it reports.
   * Reports from any other agent are ignored.
   */
  started?: Record<string, { tree?: string; files?: Snapshot }>;
  /** Workers that reported done, by ID. */
  done?: string[];
  /** Workers still blocked, by ID, each with the agents that had started by then. */
  blocks?: Record<string, string[]>;
  /** Why the build hasn't passed although a worker has reported. */
  unbuilt?: string;
  /** Agents that have started and not yet reported, by ID, as their type. */
  working?: Record<string, string>;
  /**
   * Set by a report until the orchestrator has been told the next step. `unread`: a report was
   * finally rejected. `dropped`: why a report didn't count. `held`: another agent has started, so only the warning waits.
   */
  handoff?: { blocked?: boolean; unread?: boolean; dropped?: string; held?: boolean };
  /** Set while the token budget has the run paused. */
  overBudget?: { used: number; limit: number };
  /** What the run may use in all, once resumed over its budget. */
  allowance?: number;
  /** Passed stages, each with the working-tree fingerprint it passed on. */
  passed: Partial<Record<Stage, string>>;
  /** What the last failure was, to send back to a worker. */
  failures: string[];
  /** Every failure counted against the run, by the stage that found it. Unset in runs saved by 0.2.0. */
  caught?: Caught[];
  /** Set once a failure is counted, until a worker builds again; in solo runs, until the gate passes. */
  awaitingFix: boolean;
  /** Solo runs: the code each stage last failed on, so that repeating it isn't counted again. */
  failedOn?: Partial<Record<Caught['stage'], { tree: string; failures: string[] }>>;
  score?: number;
  /** Consecutive blocked stops with no progress, so a user is never trapped. */
  stalls: number;
  /** Rejected reports per agent ID. */
  rejected: Record<string, number>;
  /** The contract part each worker's first edit chose, by agent ID. */
  claims?: Record<string, number>;
  /** Lessons from fixes, saved to learning.md only if the run finishes. */
  lessons?: string[];
  /** Minor issues from the last report of each reviewer, left unfixed. */
  notes?: Partial<Record<'test' | 'evaluate', string[]>>;
}

export interface Settings {
  passScore: number;
  maxRetries: number;
  /** Unset in configs saved by 0.2.0. */
  tokenBudget?: number;
  commands: Record<string, string>;
  models: { finalRetry: { model: string; effort: string } };
}

export const runsDir = (root: string) => join(root, '.crewloop', 'runs');
export const runDir = (root: string, id: string) => join(runsDir(root), id);

export function loadSettings(root: string): Settings {
  return JSON.parse(readFileSync(join(root, '.crewloop', 'config.json'), 'utf8')) as Settings;
}

export function save(root: string, run: Run): void {
  const file = join(runDir(root, run.id), 'state.json');
  mkdirSync(runDir(root, run.id), { recursive: true });
  if (!isOpen(run)) run.ended ??= Date.now();
  writeFileSync(`${file}.tmp`, JSON.stringify(run, null, 2));
  renameSync(`${file}.tmp`, file);
}

export function allRuns(root: string): Run[] {
  if (!existsSync(runsDir(root))) return [];
  return readdirSync(runsDir(root))
    .flatMap((id) => {
      try {
        return [JSON.parse(readFileSync(join(runDir(root, id), 'state.json'), 'utf8')) as Run];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.created - a.created);
}

export const isOpen = (run: Run) => run.status === 'active' || run.status === 'paused';

/**
 * This chat's newest open run, or else its newest. An open one wins, as a run resumed from another
 * chat may be older than one already closed here. Without a session ID, all runs count.
 */
export function currentRun(root: string, session: string): Run | undefined {
  const own = allRuns(root).filter((run) => !session || !run.session || run.session === session);
  return own.find(isOpen) ?? own[0];
}

const STALE_LOCK = 10_000;

/** Parallel workers finish at the same moment, so updates take a lock. */
export function locked<T>(root: string, work: () => T): T {
  const lock = join(runsDir(root), '.lock');
  mkdirSync(runsDir(root), { recursive: true });
  const began = Date.now();
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      // Longer than a lock takes to count as left behind.
      if (Date.now() - began > STALE_LOCK + 5_000) throw error;
      // A crashed process leaves the lock behind.
      const held = statSync(lock, { throwIfNoEntry: false });
      if (held && Date.now() - held.mtimeMs > STALE_LOCK) rmSync(lock, { recursive: true, force: true });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    return work();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
