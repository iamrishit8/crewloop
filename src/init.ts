import { homedir } from 'node:os';
import { resolve } from 'node:path';
import * as p from '@clack/prompts';
import { refuseWhileRunning } from './auto/files.js';
import { defaultConfig, parseConfig, validate, type Config } from './config.js';
import { detect } from './detect.js';
import { artifacts } from './templates.js';
import { ask, Cancelled, confirmWrite } from './wizard.js';
import { applyChanges, planChanges, readInside, type Change } from './writer.js';

export interface InitOptions {
  yes?: boolean;
  dryRun?: boolean;
  force?: boolean;
}

export async function init(root: string, options: InitOptions): Promise<void> {
  if (resolve(root) === resolve(homedir())) {
    throw new Error('This is your home folder. Run crewloop init inside a project.');
  }
  if (!options.yes && !(process.stdin.isTTY && process.stdout.isTTY)) {
    throw new Error('No terminal to ask questions in. Use --yes to accept the defaults.');
  }

  if (!options.dryRun) refuseWhileRunning(root);

  const detected = detect(root);
  const saved = readInside(root, '.crewloop/config.json');
  const fallback = defaultConfig(detected.commands);
  let config: Config = saved === undefined ? fallback : parseConfig(saved, fallback);

  p.intro('crewloop');
  p.log.info(`${root}\nDetected: ${detected.stacks.join(', ') || 'no known stack'}`);

  try {
    if (!options.yes) config = await ask(config);
    validate(config);

    const changes = planChanges(root, artifacts(config), options.force);
    const pending = changes.filter((c) => c.action !== 'unchanged' && c.action !== 'keep');
    report(changes, pending);

    if (options.dryRun) return p.outro('Dry run: nothing was written.');
    if (pending.length === 0) return p.outro('Already up to date.');
    if (!options.yes && !(await confirmWrite())) throw new Cancelled();

    applyChanges(root, changes);
    if (config.commands.lint) {
      p.log.info('If your linter or formatter checks .crewloop/, add that folder to its ignore list.');
    }
    p.outro('Installed. Restart Claude Code, then run /crewloop followed by your task.');
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error;
    p.cancel('Cancelled. Nothing was written.');
    process.exitCode = 1;
  }
}

export function report(changes: Change[], pending: Change[]): void {
  if (pending.length > 0) {
    const lines = pending.map((c) => `${c.action.padEnd(7)} ${c.path}${c.backup ? ' (backup kept)' : ''}`);
    p.note(lines.join('\n'), 'Changes');
  }
  const kept = changes.filter((c) => c.action === 'keep');
  if (kept.length > 0) {
    const lines = kept.map((c) => `${c.path}: ${c.reason}`);
    p.log.warn(`Left as they are:\n${lines.join('\n')}\nRunning crewloop update --force replaces edited files (a backup is kept).`);
  }
}
