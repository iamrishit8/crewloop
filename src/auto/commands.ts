/** `crewloop auto plan`, the controls and `status`. */
import { randomUUID } from 'node:crypto';
import * as p from '@clack/prompts';
import { allRuns, isOpen, locked, save } from '../runtime/state.js';
import { readInside } from '../writer.js';
import {
  clearControl,
  lockRunner,
  readControl,
  readState,
  readTasks,
  runnerAlive,
  saveState,
  sendControl,
  TASKS,
  write,
  type Control,
} from './files.js';
import { endOrphan, orphanNote, runSession } from './session.js';
import { taskRun } from './runner.js';
import { setup } from './setup.js';

const MAX_TASKS = 50;

export async function plan(root: string, goal: string, options: { force?: boolean }): Promise<void> {
  const { auto } = setup(root);
  if (runnerAlive(root) !== undefined) throw new Error('A runner is working from the list. Pause or cancel it first.');
  const orphan = endOrphan(root);
  if (orphan && !orphan.ended) throw new Error(orphanNote(orphan));
  if (orphan) console.log(orphanNote(orphan));
  const tasks = readTasks(root);
  const unfinished = tasks.length ? tasks.some((t) => !t.done) : (readInside(root, TASKS) ?? '').trim() !== '';
  if (unfinished && !options.force) throw new Error(`${TASKS} has an unfinished list. Use --force to replace it.`);

  p.intro('crewloop auto plan');
  const aim = goal.replace(/\s+/g, ' ').trim();
  const deadline = Date.now() + auto.sessionMinutes * 60_000;
  const prompt = `Break this goal into small tasks for this project, each able to be built, tested and committed on its own, in order. Read what you need; change nothing. Reply with only the list, one "- [ ] task" line per task, at most ${auto.maxTasks}.

Goal: ${aim}`;
  const args = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--session-id',
    randomUUID(),
    '--permission-mode',
    'dontAsk',
    '--disallowedTools',
    'Edit',
    'Write',
    'NotebookEdit',
    'Bash',
    '--allowedTools',
    'Read',
    'Grep',
    'Glob',
  ];
  // Holds the lock, so the session can be found if this process dies.
  const release = lockRunner(root);
  let result;
  try {
    clearControl(root);
    result = await runSession(root, args, () =>
      Date.now() > deadline ? 'timeout' : readControl(root) === 'cancel' ? 'cancel' : undefined,
    );
  } finally {
    release();
  }
  const found = [...result.text.matchAll(/^\s*[-*] \[ \] +(.*\S)/gm)].map((m) => m[1]!.slice(0, 300)).slice(0, MAX_TASKS);
  if (result.ended || !found.length) {
    throw new Error(`No task list came back, so nothing was written.\n${result.errors.trim() || result.text.slice(0, 500)}`);
  }
  write(root, TASKS, `# Tasks\n\nGoal: ${aim}\n\n${found.map((task) => `- [ ] ${task}`).join('\n')}\n`);
  p.note(found.map((task, i) => `${i + 1}. ${task}`).join('\n'), 'Tasks');
  p.outro(`Written to ${TASKS}. Edit it if you like, then run: crewloop auto run`);
}

export function control(root: string, wanted: Control): void {
  if (runnerAlive(root) !== undefined) {
    // A later, milder request doesn't take back a cancel.
    if (readControl(root) !== 'cancel') sendControl(root, wanted);
    console.log(`Asked the runner to ${wanted}.`);
    return;
  }
  const orphan = endOrphan(root);
  if (orphan) console.log(orphanNote(orphan));
  const state = readState(root);
  if (!state || state.status === 'done' || state.status === 'cancelled') return console.log('Nothing is running.');
  if (wanted !== 'cancel') return console.log(`No runner is working. The list is ${state.status}.`);
  const id = taskRun(root, state.current)?.id;
  if (id) {
    locked(root, () => {
      const run = allRuns(root).find((r) => r.id === id);
      if (run && isOpen(run)) save(root, { ...run, status: 'cancelled' });
    });
  }
  state.status = 'cancelled';
  delete state.current;
  delete state.reason;
  saveState(root, state);
  console.log('Cancelled. Changes already in the working tree were left there.');
}

export function status(root: string): void {
  const orphan = endOrphan(root);
  if (orphan) console.log(orphanNote(orphan));
  const state = readState(root);
  const tasks = readTasks(root);
  if (!state && !tasks.length) return console.log('No task list. Write one with crewloop auto plan "<goal>".');
  const alive = runnerAlive(root) !== undefined;
  if (state) {
    const shown = state.status === 'running' && !alive ? 'interrupted (the runner is gone)' : state.status;
    console.log(`${shown}${state.reason ? `: ${state.reason}` : ''}, on ${state.branch}`);
    if (state.current) console.log(`Current: ${state.current.task}`);
  } else console.log('Not started.');
  for (const { task, done } of tasks) console.log(`- [${done ? 'x' : ' '}] ${task}`);
}
