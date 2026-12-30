/** One `claude -p` session: finding the binary, following its event stream and ending it. */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { noteChild, readLock, removeLock, runnerAlive } from './files.js';

export interface Usage {
  status?: string;
  overage: boolean;
  /** Shares of the limits used, from 0 to 1. */
  fiveHour?: number;
  week?: number;
  /** When the five-hour limit resets, in milliseconds. */
  resetsAt?: number;
}

export interface Seen {
  /** Context size of the latest main-session reply. */
  context: number;
  window?: number;
  usage?: Usage;
  /** The final result, or else the latest text the main session wrote. */
  text: string;
}

export interface Result extends Seen {
  /** Why the runner ended the session. Unset if it ended by itself. */
  ended?: string;
  code: number | null;
  errors: string;
}

/** The command and leading arguments that start Claude Code. */
export function claude(): [string, string[]] {
  const given = process.env.CLAUDE_BIN;
  if (given) {
    if (!existsSync(given)) throw new Error(`CLAUDE_BIN points to ${given}, which does not exist.`);
    // A script is run with Node, which works on every platform without a shell.
    return /\.[cm]?js$/.test(given) ? [process.execPath, [resolve(given)]] : [resolve(given), []];
  }
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const found = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)
    .map((folder) => join(folder, name))
    .find((path) => existsSync(path) && statSync(path).isFile());
  if (!found) throw new Error(`Claude Code (${name}) is not on PATH. Set CLAUDE_BIN to its full path.`);
  return [found, []];
}

type Event = {
  type?: string;
  parent_tool_use_id?: string | null;
  message?: { model?: string; usage?: Record<string, unknown>; content?: { type?: string; text?: string }[] };
  result?: unknown;
  modelUsage?: Record<string, { contextWindow?: unknown }>;
  rate_limit_info?: {
    status?: string;
    resetsAt?: number;
    isUsingOverage?: boolean;
    unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number } | undefined>;
  };
};

const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** Takes what the runner needs from one line of the stream. Anything unexpected is skipped. */
export function reader(seen: Seen): (line: string) => void {
  let model = '';
  return (line) => {
    let event: Event;
    try {
      event = JSON.parse(line) as Event;
    } catch {
      return;
    }
    if (event?.type === 'assistant' && !event.parent_tool_use_id) {
      const { usage, content } = event.message ?? {};
      model = event.message?.model ?? model;
      if (usage) {
        seen.context = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce(
          (sum, key) => sum + (number(usage[key]) ?? 0),
          0,
        );
      }
      const text = Array.isArray(content) ? content.flatMap((c) => (c?.type === 'text' && c.text ? [c.text] : [])) : [];
      if (text.length) seen.text = text.join('\n');
    } else if (event?.type === 'result') {
      if (typeof event.result === 'string' && event.result) seen.text = event.result;
      const models = Object.entries(event.modelUsage ?? {});
      // The main session's model, not an agent's, which may have a different window.
      const own = models.find(([name]) => model && name.startsWith(model)) ?? (models.length === 1 ? models[0] : undefined);
      seen.window = number(own?.[1]?.contextWindow) ?? seen.window;
    } else if (event?.type === 'rate_limit_event' && event.rate_limit_info) {
      const info = event.rate_limit_info;
      const five = info.unifiedWindows?.five_hour;
      const resetsAt = number(five?.resetsAt) ?? number(info.resetsAt);
      seen.usage = {
        status: info.status,
        overage: info.isUsingOverage === true,
        fiveHour: number(five?.utilization),
        week: number(info.unifiedWindows?.seven_day?.utilization),
        resetsAt: resetsAt === undefined ? undefined : resetsAt * 1000,
      };
    }
  };
}

/** Ends a process and whatever it started. */
function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F']);
    return;
  }
  // The group, or the process alone if it leads none.
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 'SIGKILL');
      return;
    } catch {
      // Already gone.
    }
  }
}

function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** When a process started, which tells it from a later one given the same ID. */
function startedAt(pid: number): string | undefined {
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      // The name before the last bracket may hold spaces.
      return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    } catch {
      return undefined;
    }
  }
  const [command, args] =
    process.platform === 'win32'
      ? ['powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).StartTime.Ticks`]]
      : ['ps', ['-o', 'lstart=', '-p', String(pid)]];
  const result = spawnSync(command as string, args as string[], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
  });
  return result.status === 0 ? result.stdout.trim() || undefined : undefined;
}

export interface Orphan {
  pid: number;
  ended: boolean;
  group?: boolean;
}

/**
 * Ends a session whose runner was killed or crashed, as nothing else limits it. `ended` is false
 * when what is running can't be shown to be that session, so it is left for the user. `group`
 * means the session itself is gone and only its process group is left.
 */
export function endOrphan(root: string): Orphan | undefined {
  if (runnerAlive(root) !== undefined) return;
  const child = readLock(root)?.child;
  // Never 0 or 1, which would signal far more than a session.
  if (!child || !Number.isInteger(child.pid) || child.pid <= 1) return;
  if (exists(child.pid)) {
    const now = startedAt(child.pid);
    if (!now || !child.started) return { pid: child.pid, ended: false };
    // The ID now belongs to something else.
    if (now !== child.started) return void removeLock(root);
  } else if (process.platform === 'win32' || !exists(-child.pid)) {
    // Nothing left of it, not even a command it started.
    return void removeLock(root);
  } else {
    // Without its leader, nothing shows the group is still the session's.
    return { pid: child.pid, ended: false, group: true };
  }
  killTree(child.pid);
  removeLock(root);
  return { pid: child.pid, ended: true };
}

/** Says what became of a left-over session. */
export function orphanNote({ pid, ended, group }: Orphan): string {
  if (group) {
    return `Processes in group ${pid}, from a runner that died, are still running and can't be confirmed as its session. Check them (pgrep -g ${pid}), end them, then delete .crewloop/auto/runner.json.`;
  }
  return ended
    ? `Ended a session (process ${pid}) left running by a runner that died.`
    : `A session (process ${pid}) from a runner that died may still be running. End it, then delete .crewloop/auto/runner.json.`;
}

const POLL = 200;
/** Closing the terminal or quitting must end the session too, as it is in its own process group. */
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGBREAK'] as const;

/** Runs a session to its end. `check` is asked as it goes, and ends it by giving a reason. */
export function runSession(
  root: string,
  args: string[],
  check: (seen: Seen) => string | undefined,
): Promise<Result> {
  const [command, leading] = claude();
  const env = { ...process.env };
  // Started from inside Claude Code, the child must not take over that chat's identity.
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.CLAUDECODE;

  return new Promise((done, failed) => {
    const child = spawn(command, [...leading, ...args], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Its own process group, so that ending it ends its commands too.
      detached: process.platform !== 'win32',
    });
    const end = (reason: string) => {
      ended = reason;
      if (child.pid !== undefined) killTree(child.pid);
    };
    // Covers a runner that exits on an error of its own.
    const abandon = () => end('interrupted');
    const seen: Seen = { context: 0, text: '' };
    const read = reader(seen);
    let buffer = '';
    let errors = '';
    let ended: string | undefined;
    let grace: NodeJS.Timeout | undefined;

    const poll = setInterval(() => {
      if (ended) return;
      try {
        const reason = check(seen);
        if (reason) end(reason);
      } catch {
        // A file caught mid-write is read again next time.
      }
    }, POLL);
    for (const signal of SIGNALS) process.on(signal, abandon);
    process.on('exit', abandon);
    if (child.pid !== undefined) {
      noteChild(root, { pid: child.pid });
      noteChild(root, { pid: child.pid, started: startedAt(child.pid) });
    }

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop()!.slice(-16_000_000);
      lines.forEach(read);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      errors = (errors + chunk).slice(-2000);
    });

    const settle = () => {
      clearInterval(poll);
      clearTimeout(grace);
      for (const signal of SIGNALS) process.off(signal, abandon);
      process.off('exit', abandon);
      noteChild(root, undefined);
    };
    child.on('error', (error) => {
      settle();
      failed(new Error(`Could not start Claude Code: ${error.message}`));
    });
    // A command left running can hold the output open after the session has gone.
    child.on('exit', () => {
      // What it left running must not change files from here on, least of all during the commit.
      // By group only, as the ID alone is free again. Windows has no such group to end.
      if (process.platform !== 'win32' && child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // Nothing was left.
        }
      }
      grace = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 2000);
    });
    child.on('close', (code) => {
      settle();
      read(buffer);
      done({ ...seen, ended, code, errors });
    });
  });
}
