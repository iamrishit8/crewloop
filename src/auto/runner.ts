/**
 * `crewloop auto run` and `resume`: one `claude -p` session per task, committing each task whose
 * Crewloop run ended done. Every loop here has a limit, and every limit ends in a resumable stop.
 */
import { randomUUID } from 'node:crypto';
import * as p from '@clack/prompts';
import { fingerprint } from '../runtime/checks.js';
import { allRuns, isOpen, locked, save, type Run } from '../runtime/state.js';
import { budgetOf, tokensUsed } from '../runtime/tokens.js';
import { confirmWrite } from '../wizard.js';
import {
  clearControl,
  HANDOFF,
  lockRunner,
  pin,
  readControl,
  readState,
  readTasks,
  repinned,
  runnerAlive,
  saveState,
  TASKS,
  tick,
  writeHandoff,
  type State,
} from './files.js';
import { branch, commit, createBranch, dirty, dirtyOutside, isRepository, newBranch } from './git.js';
import { claude, endOrphan, orphanNote, runSession, type Seen, type Usage } from './session.js';
import { allowedTools, setup, unruledChecks, type Setup } from './setup.js';

export interface RunOptions {
  yes?: boolean;
}

/** Waits for a usage reset in one invocation, and the longest of them. */
const MAX_WAITS = 5;
const MAX_WAIT = 6 * 60 * 60 * 1000;
const DEFAULT_WINDOW = 200_000;
const ASKED = 'after a task, as asked';

type Verdict = { stop: string } | { until: number } | undefined;

export function judgeUsage(usage: Usage | undefined, limit: number): Verdict {
  if (!usage) return;
  const share = limit / 100;
  if (usage.overage) return { stop: 'paid usage beyond your plan is in use' };
  if ((usage.week ?? 0) >= share) return { stop: `the weekly usage limit is at ${limit}% or more` };
  // A warning, such as `allowed_warning`, is not the limit.
  if (usage.status !== 'rejected' && (usage.fiveHour ?? 0) < share) return;
  if (usage.resetsAt === undefined) return { stop: 'the usage limit is reached and no reset time is given' };
  // A reading from before the reset says nothing now.
  if (usage.resetsAt <= Date.now()) return;
  return { until: usage.resetsAt };
}

export async function run(root: string, options: RunOptions, resume = false): Promise<void> {
  if (!isRepository(root)) throw new Error('crewloop auto needs a Git repository.');
  const prepared = setup(root);
  clearOrphan(root);
  if (runnerAlive(root) !== undefined) throw new Error('A runner is already working in this project. See crewloop auto status.');
  const saved = readState(root);
  const open = saved && saved.status !== 'done' && saved.status !== 'cancelled' ? saved : undefined;
  if (resume && !open) throw new Error('There is no paused or stopped list to resume. Use crewloop auto run.');
  if (!resume && open) {
    throw new Error(`A list is ${open.status}. Continue it with crewloop auto resume, or drop it with crewloop auto cancel.`);
  }

  const tasks = readTasks(root)
    .filter((t) => !t.done)
    .map((t) => t.task);
  // A task already under way stays first, even if its line was changed since.
  const current = open?.current?.task;
  // Only its own line is moved up: another with the same text is another task.
  if (current && tasks.includes(current)) tasks.splice(tasks.indexOf(current), 1);
  const queue = current ? [current, ...tasks] : tasks;
  // Paused as the last task ended, so there is nothing left to do.
  if (open && !queue.length) return finish(root, open, 'done');
  if (!queue.length) throw new Error(`No open tasks in ${TASKS}. Write one with crewloop auto plan "<goal>".`);

  const name = open?.branch ?? newBranch(root);
  if (open && branch(root) !== name) throw new Error(`This list belongs on branch ${name}. Switch to it first.`);
  const last = taskRun(root, open?.current);
  // A finished run that can't be committed, with its changes gone, is left and the task done again.
  const redo = last?.status === 'done' && refusal(root, last) !== undefined && !dirty(root);
  const underWay = last !== undefined && !redo;
  if (!underWay && dirty(root)) throw new Error('There are uncommitted changes. Commit or set them aside first.');
  claude();

  const pins = pin(root);
  const repinnedSince = saved?.pins ? repinned(saved.pins, pins) : [];
  await approve(prepared, queue, name, underWay && dirty(root), repinnedSince, options);
  // Again, as taking the lock forgets the session of a runner that died during the prompt.
  clearOrphan(root);
  const release = lockRunner(root);
  try {
    // A cancel or another runner may have got in while approval was awaited.
    if (JSON.stringify(readState(root)) !== JSON.stringify(saved)) {
      throw new Error('The list changed while waiting for approval. Nothing was run.');
    }
    clearControl(root);
    if (!open) createBranch(root, name);
    const state: State = open ?? { status: 'running', branch: name, done: [] };
    // Resuming after a stop is a fresh approval, so the task gets its sessions again.
    if (state.status === 'stopped' && state.current) Object.assign(state.current, { sessions: 0, failures: 0 });
    if (redo && state.current) {
      delete state.current.runId;
      delete state.current.session;
    }
    state.pins = pins;
    const tracked = taskRun(root, state.current);
    if (tracked) allowMore(root, prepared, tracked.id);
    state.status = 'running';
    delete state.reason;
    saveState(root, state);
    try {
      await drive(root, prepared, state, queue);
    } catch (error) {
      finish(root, state, 'stopped', error instanceof Error ? error.message : String(error));
      throw error;
    }
  } finally {
    try {
      clearControl(root);
    } finally {
      release();
    }
  }
}

function clearOrphan(root: string): void {
  const orphan = endOrphan(root);
  if (orphan && !orphan.ended) throw new Error(orphanNote(orphan));
  if (orphan) p.log.warn(orphanNote(orphan));
}

/** An approved resume allows a run over its token budget one more, as `resume` in the runtime does. */
function allowMore(root: string, { config }: Setup, id: string): void {
  change(root, id, (run) => {
    if (!isOpen(run) || !run.overBudget) return;
    const budget = budgetOf(config);
    if (budget) run.allowance = tokensUsed(run) + budget;
    delete run.overBudget;
  });
}

async function approve(
  prepared: Setup,
  queue: string[],
  name: string,
  leftovers: boolean,
  changed: string[],
  options: RunOptions,
) {
  const { auto } = prepared;
  const unruled = unruledChecks(prepared);
  p.intro('crewloop auto');
  p.note(queue.map((task, i) => `${i + 1}. ${task}`).join('\n'), 'Tasks');
  p.note(
    [
      `Branch: ${name} (nothing is pushed)`,
      `Permission mode: ${auto.permissionMode}`,
      `Allowed tools: ${allowedTools(prepared).join(', ')}`,
      `Limits: ${auto.maxTasks} tasks, ${auto.maxSessionsPerTask} sessions per task, ${auto.sessionMinutes} minutes per session,`,
      `  context ${auto.contextLimit * 100}%, usage ${auto.usageLimit}%`,
      ...(leftovers ? ['Uncommitted changes in this folder will be committed with the first task.'] : []),
      ...(changed.length ? [`Changed since the last approval, and accepted by this one: ${changed.join(', ')}`] : []),
      ...(unruled.length ? [`No permission rule, as * would match other commands: ${unruled.join('; ')}`] : []),
    ].join('\n'),
    'Unattended run',
  );
  if (options.yes) return;
  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    throw new Error('No terminal to approve in. Use --yes to start without asking.');
  }
  if (!(await confirmWrite('Start?').catch(() => false))) throw new Error('Not approved. Nothing was run.');
}

function finish(root: string, state: State, status: State['status'], reason?: string): void {
  state.status = status;
  state.reason = reason;
  if (status === 'cancelled') {
    const run = taskRun(root, state.current);
    // A run that finished or gave up keeps saying so.
    if (run) change(root, run.id, (r) => void (isOpen(r) && (r.status = 'cancelled')));
    delete state.current;
  }
  saveState(root, state);
  const left = status !== 'done' && dirty(root) ? ' Uncommitted changes were left in the working tree.' : '';
  p.outro(`${status === 'done' ? 'All tasks done' : status}${reason ? `: ${reason}` : ''}.${left}`);
  if (status === 'stopped' && reason !== ASKED) process.exitCode = 1;
}

/**
 * The run doing a task: the one recorded, or else the first its latest session started, which a
 * runner that died may not have recorded. A later one would treat that one's changes as there before.
 */
export function taskRun(root: string, current: State['current']): Run | undefined {
  if (!current) return undefined;
  const { runId, session } = current;
  // Newest first, so the last match is the first started.
  return allRuns(root).findLast((r) => (runId ? r.id === runId : r.session === session));
}

/** A run that gave up or was dropped stays that way: reviving it could commit what it rejected. */
const closed = (run: Run | undefined) => run?.status === 'escalated' || run?.status === 'cancelled';

const gaveUp = (task: string, run: Run) =>
  `"${task}" did not finish: its Crewloop run ${run.id} is ${run.status}, and is not revived. ` +
  'Look at the changes, then drop the list with crewloop auto cancel';

/** Why a finished run doesn't finish its task, if it doesn't. */
function refusal(root: string, run: Run): string | undefined {
  if (run.tier === 'trivial') {
    return (
      `run ${run.id} is trivial tier, which nobody reviewed, so nothing was committed. Commit or set aside ` +
      'its changes, then crewloop auto resume does the task again, or drop the list with crewloop auto cancel'
    );
  }
  if (run.passed.gate !== fingerprint(root, run.base)) {
    return (
      `the code changed after run ${run.id} passed the gate, so nothing was committed. Set aside the later ` +
      'changes and run crewloop auto resume, or commit what you want yourself and run crewloop auto cancel'
    );
  }
  return undefined;
}

/** Says which approved settings have changed since, as a session could loosen its own checks or limits. */
function tampered(root: string, state: State): string | undefined {
  const names = repinned(state.pins!, pin(root));
  if (!names.length) return undefined;
  return `${names.join(', ')} changed since approval, so nothing more is committed or run. Check it, then crewloop auto resume accepts it`;
}

function change(root: string, id: string, edit: (run: Run) => void): void {
  locked(root, () => {
    const run = allRuns(root).find((r) => r.id === id);
    if (!run) return;
    edit(run);
    save(root, run);
  });
}

/** Hands an unfinished run to a new session, so that its baseline, checks and retries are kept. */
function moveRun(root: string, id: string, session: string): void {
  change(root, id, (run) => {
    if (closed(run)) return;
    if (run.session !== session) (run.earlier ??= []).push({ session: run.session, until: Date.now() });
    run.session = session;
    run.status = 'active';
    run.stalls = 0;
    // Its agents ended with the old session.
    delete run.working;
    // What the orchestrator hasn't heard yet is for the new one.
    const { blocked, unread, dropped } = run.handoff ?? {};
    if (blocked || unread || dropped) run.handoff = { blocked, unread, dropped };
    else delete run.handoff;
    delete run.ended;
  });
}

async function drive(root: string, prepared: Setup, state: State, queue: string[]): Promise<void> {
  const { auto } = prepared;
  let usage: Usage | undefined;
  let usageSeen = false;
  let warned = false;
  let completed = 0;
  let waits = 0;

  while (queue.length) {
    const control = readControl(root);
    if (control === 'cancel') return finish(root, state, 'cancelled');
    if (control === 'pause') return finish(root, state, 'paused');
    if (control === 'stop' && !state.current) return finish(root, state, 'stopped', ASKED);
    if (!state.current && completed >= auto.maxTasks) {
      return finish(root, state, 'stopped', `the limit of ${auto.maxTasks} tasks is reached`);
    }

    const verdict = judgeUsage(usage, auto.usageLimit);
    if (verdict && 'stop' in verdict) return finish(root, state, 'stopped', verdict.stop);
    if (verdict) {
      if (++waits > MAX_WAITS) return finish(root, state, 'stopped', `waited for usage ${MAX_WAITS} times`);
      if (verdict.until - Date.now() > MAX_WAIT) return finish(root, state, 'stopped', 'the usage limit resets too far ahead');
      p.log.info(`Usage limit reached. Waiting until ${new Date(verdict.until).toLocaleTimeString()}.`);
      // `stop` waits for the task to end, so only these two cut the wait short.
      while (Date.now() < verdict.until + 1000 && !['pause', 'cancel'].includes(readControl(root) ?? '')) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      usage = undefined;
      continue;
    }

    const altered = tampered(root, state);
    if (altered) return finish(root, state, 'stopped', altered);

    const current = (state.current ??= { task: queue[0]!, sessions: 0, failures: 0 });
    const tracked = taskRun(root, current);
    current.runId = tracked?.id;
    if (tracked?.status === 'done') {
      // Done, but the commit didn't happen last time.
      const refused = refusal(root, tracked);
      if (refused) return finish(root, state, 'stopped', refused);
      complete(root, state, queue);
      completed++;
      continue;
    }
    if (tracked && closed(tracked)) return finish(root, state, 'stopped', gaveUp(current.task, tracked));
    if (tracked?.overBudget) {
      return finish(root, state, 'stopped', `run ${tracked.id} is over its token budget. crewloop auto resume allows it one more`);
    }
    if (current.sessions >= auto.maxSessionsPerTask) {
      return finish(root, state, 'stopped', `"${current.task}" used all ${auto.maxSessionsPerTask} sessions`);
    }
    // A new run would take these changes, and any check they break, as already there.
    if (!tracked && dirty(root)) {
      return finish(root, state, 'stopped', 'there are changes that no Crewloop run covers');
    }

    const session = randomUUID();
    if (tracked) moveRun(root, tracked.id, session);
    const handoff = writeHandoff(root, state, current.task);
    current.sessions++;
    // Saved first, so that its run can be found even if this runner dies.
    current.session = session;
    saveState(root, state);
    p.log.step(`${current.task} (session ${current.sessions} of ${auto.maxSessionsPerTask})`);

    const result = await runSession(
      root,
      sessionArgs(prepared, session, prompt(current.task, handoff, tracked?.id)),
      watcher(root, prepared, state, () => {
        const run = taskRun(root, current);
        if (run && current.runId !== run.id) {
          current.runId = run.id;
          saveState(root, state);
        }
        return run;
      }),
    );
    const found = taskRun(root, current);
    current.runId = found?.id;
    state.window = result.window ?? state.window;
    state.note = note(result.text) ?? state.note;
    usage = result.usage;
    usageSeen ||= usage !== undefined;
    if (!usageSeen && !warned) {
      warned = true;
      p.log.warn(`Usage can't be read, so the usage limit is not applied.`);
    }
    saveState(root, state);

    // Also one sent too late for the watcher to see.
    if (result.ended === 'cancel' || readControl(root) === 'cancel') return finish(root, state, 'cancelled');
    if (branch(root) !== state.branch) return finish(root, state, 'stopped', `the branch is no longer ${state.branch}`);
    const changed = tampered(root, state);
    if (changed) return finish(root, state, 'stopped', changed);
    if (found?.status === 'done') {
      const refused = refusal(root, found);
      if (refused) return finish(root, state, 'stopped', refused);
      complete(root, state, queue);
      completed++;
      if (result.ended === 'interrupted') return finish(root, state, 'paused', 'interrupted');
      continue;
    }
    writeHandoff(root, state, current.task);
    if (found && closed(found)) return finish(root, state, 'stopped', gaveUp(current.task, found));
    if (result.ended === 'interrupted') return finish(root, state, 'paused', 'interrupted');
    if (result.ended === 'pause' || result.ended === 'usage' || judgeUsage(usage, auto.usageLimit)) {
      // Not the task's doing, so the session isn't counted against it.
      current.sessions--;
      saveState(root, state);
      continue;
    }
    if (result.ended === 'context') {
      p.log.info('The context limit is reached. Continuing in a new session.');
      continue;
    }
    const why =
      result.ended === 'timeout'
        ? `the session passed ${auto.sessionMinutes} minutes`
        : `its Crewloop run is ${found ? found.status : 'missing'}${result.code ? ` and Claude Code exited ${result.code}` : ''}`;
    p.log.warn(`Not finished: ${why}.${result.errors.trim() ? `\n${result.errors.trim()}` : ''}`);
    if (++current.failures > 1) return finish(root, state, 'stopped', `"${current.task}" did not finish: ${why}`);
    saveState(root, state);
  }
  // Sent while the last task was ending.
  const control = readControl(root);
  if (control === 'cancel') return finish(root, state, 'cancelled');
  finish(root, state, control === 'pause' ? 'paused' : 'done');
}

/** Commits, then ticks. */
function complete(root: string, state: State, queue: string[]): void {
  const { task } = state.current!;
  const committed = commit(root, task);
  tick(root, task);
  state.done.push(task);
  queue.shift();
  delete state.current;
  saveState(root, state);
  writeHandoff(root, state, queue[0]);
  p.log.success(`${task}${committed ? '' : ' (nothing to commit)'}`);
  if (dirtyOutside(root)) p.log.warn('Changes outside the project folder were not committed.');
}

/** Says when to end a running session, and why. */
function watcher(root: string, { auto }: Setup, state: State, find: () => Run | undefined) {
  const deadline = Date.now() + auto.sessionMinutes * 60_000;
  let mark: { run: string; busy: boolean } | undefined;
  return (seen: Seen) => {
    // First, so that nothing else going wrong can lift the time limit.
    if (Date.now() > deadline) return 'timeout';
    const control = readControl(root);
    if (control === 'cancel') return 'cancel';
    // Records the run as soon as there is one.
    const run = find();
    const full = seen.context > auto.contextLimit * (seen.window ?? state.window ?? DEFAULT_WINDOW);
    const limited = judgeUsage(seen.usage, auto.usageLimit) !== undefined;
    if (control !== 'pause' && !full && !limited) return;

    const busy = Object.keys(run?.working ?? {}).length > 0;
    if (full && !busy) return 'context';
    // A step ends when no agent is working and the run has moved on since we were asked.
    const now = JSON.stringify(run ?? null);
    mark ??= { run: now, busy };
    if (busy || (!mark.busy && now === mark.run)) return;
    return control === 'pause' ? 'pause' : limited ? 'usage' : undefined;
  };
}

/** Each value is its own argument, and nothing goes through a shell. */
function sessionArgs(prepared: Setup, session: string, text: string): string[] {
  return [
    '-p',
    text,
    '--output-format',
    'stream-json',
    '--verbose',
    '--session-id',
    session,
    '--permission-mode',
    prepared.auto.permissionMode,
    '--allowedTools',
    ...allowedTools(prepared),
  ];
}

function prompt(task: string, handoff: string, runId: string | undefined): string {
  const resumed = runId
    ? `\nCrewloop run ${runId} for this task is unfinished and now belongs to this session. Don't start a new one: run \`node .crewloop/runtime/cli.js status\` and continue it.\n`
    : '';
  return `Use the crewloop skill for this task, never its trivial tier. Don't commit, and don't ask questions: nobody is watching. End your reply with a "HANDOFF:" section saying what you did, what you learned and what is left.

Task: ${task}
${resumed}
From earlier sessions (also in ${HANDOFF}):

${handoff}`;
}

/** The HANDOFF section, or the last thing said if the session ended before writing one. */
function note(text: string): string | undefined {
  const at = text.lastIndexOf('HANDOFF:');
  return (at === -1 ? text : text.slice(at + 'HANDOFF:'.length)).trim().slice(0, 2000) || undefined;
}

