/** Reapplies the saved config, so a newer Crewloop refreshes what it installed. */
import * as p from '@clack/prompts';
import { refuseWhileRunning } from './auto/files.js';
import { defaultConfig, parseConfig, type Config } from './config.js';
import { detect } from './detect.js';
import { report } from './init.js';
import { artifacts } from './templates.js';
import { Cancelled } from './wizard.js';
import { applyChanges, planChanges, readInside } from './writer.js';

export interface UpdateOptions {
  dryRun?: boolean;
  force?: boolean;
}

export function savedConfig(root: string): Config {
  const saved = readInside(root, '.crewloop/config.json');
  if (saved === undefined) throw new Error('Crewloop is not set up here. Run crewloop init first.');
  return parseConfig(saved, defaultConfig(detect(root).commands));
}

export const planFor = (root: string, config: Config, force?: boolean) =>
  planChanges(root, artifacts(config), force);

export async function update(root: string, options: UpdateOptions): Promise<void> {
  if (!options.dryRun) refuseWhileRunning(root);
  const config = savedConfig(root);
  p.intro('crewloop update');
  await write(root, planFor(root, config, options.force), options.dryRun);
}

/** Shows a plan and carries it out, keeping files the user edited. `confirm` is asked after the list. */
export async function write(
  root: string,
  changes: ReturnType<typeof planChanges>,
  dryRun = false,
  confirm?: () => Promise<boolean>,
): Promise<void> {
  const pending = changes.filter((c) => c.action !== 'unchanged' && c.action !== 'keep');
  report(changes, pending);
  if (dryRun) return p.outro('Dry run: nothing was written.');
  if (pending.length === 0) return p.outro('Already up to date.');
  if (confirm && !(await confirm())) throw new Cancelled();
  applyChanges(root, changes);
  p.outro('Updated. Restart Claude Code to load the changes.');
}
