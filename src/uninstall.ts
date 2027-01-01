/** `crewloop uninstall`: removes what Crewloop added and nothing else. */
import { existsSync, lstatSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as p from '@clack/prompts';
import { refuseWhileRunning } from './auto/files.js';
import { defaultConfig, parseConfig } from './config.js';
import { artifacts } from './templates.js';
import { Cancelled, confirmWrite } from './wizard.js';
import { checkInside, MANIFEST, parseSettings, planRemoval, readInside, writeFiles, hasHook, type Change } from './writer.js';

export interface UninstallOptions {
  yes?: boolean;
  dryRun?: boolean;
  force?: boolean;
}

const RUNS = '.crewloop/runs';
/** The task list and state of `crewloop auto`. */
const AUTO = '.crewloop/auto';
const IGNORE = '.crewloop/.gitignore';

export async function uninstall(root: string, options: UninstallOptions): Promise<void> {
  if (!options.yes && !options.dryRun && !(process.stdin.isTTY && process.stdout.isTTY)) {
    throw new Error('No terminal to confirm in. Use --yes to remove without asking.');
  }
  if (!options.dryRun) refuseWhileRunning(root);
  p.intro('crewloop uninstall');
  if (!isInstalled(root)) return p.outro('Crewloop is not set up here. Nothing to remove.');

  // All planning, including the path checks, happens before anything is touched.
  let changes = planRemoval(root, installed(root), options.force);
  if (readInside(root, MANIFEST) !== undefined) changes.push({ path: MANIFEST, action: 'remove' });
  const stateful = [RUNS, AUTO].filter((folder) => existsSync(checkInside(root, folder)));
  const backups = checkInside(root, '.crewloop/backups');
  // Backups are never deleted, so keep the file that stops them being committed.
  const keepIgnore = existsSync(backups) || changes.some((c) => c.backup);
  if (keepIgnore) changes = changes.filter((c) => c.path !== IGNORE || c.action !== 'remove');

  const pending = changes.filter((c) => c.action !== 'keep');
  show(pending, changes, stateful, options);
  if (pending.length === 0 && stateful.length === 0) return p.outro('Nothing to remove.');
  if (options.dryRun) return p.outro('Dry run: nothing was removed.');

  try {
    if (!options.yes && !(await confirmWrite('Remove these?'))) throw new Cancelled();
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error;
    p.cancel('Cancelled. Nothing was removed.');
    process.exitCode = 1;
    return;
  }

  writeFiles(root, changes);
  for (const folder of stateful) rmSync(join(root, folder), { recursive: true, force: true });
  prune(root, [...pending.filter((c) => c.action === 'remove').map((c) => c.path), `${RUNS}/x`]);
  p.outro('Removed. Restart Claude Code.');
}

function isInstalled(root: string): boolean {
  if (readInside(root, '.crewloop/config.json') !== undefined || readInside(root, MANIFEST) !== undefined) return true;
  const hooks = parseSettings(readInside(root, '.claude/settings.json'))?.hooks ?? {};
  return (
    Object.values(hooks).some(hasHook) ||
    (readInside(root, 'CLAUDE.md')?.includes('<!-- crewloop:start -->') ?? false)
  );
}

/** What this version would install. A broken config mustn't stop an uninstall. */
function installed(root: string) {
  const fallback = defaultConfig({ test: '', lint: '', typecheck: '' });
  const saved = readInside(root, '.crewloop/config.json');
  try {
    return artifacts(saved === undefined ? fallback : parseConfig(saved, fallback));
  } catch {
    return artifacts(fallback);
  }
}

function show(pending: Change[], changes: Change[], stateful: string[], options: UninstallOptions): void {
  const lines = pending.map((c) => `${c.action.padEnd(7)} ${c.path}${c.backup ? ' (backup kept)' : ''}`);
  lines.push(...stateful.map((folder) => `remove  ${folder}/`));
  if (lines.length) p.note(lines.join('\n'), 'Changes');
  const kept = changes.filter((c) => c.action === 'keep');
  if (kept.length) {
    const reasons = kept.map((c) => `${c.path}: ${c.reason}`);
    // Once the manifest is gone, a later --force can't tell these files are ours.
    const advice =
      options.yes && !options.dryRun
        ? "Delete them yourself if you don't want them."
        : 'To remove edited installed files too, use --force now (a backup is kept). After uninstalling, delete them yourself.';
    p.log.warn(`Left as they are:\n${reasons.join('\n')}\n${advice}`);
  }
}

/** Removes the folders that held the removed files, if nothing else is in them. */
function prune(root: string, removed: string[]): void {
  const folders = new Set<string>();
  for (const path of removed) {
    for (let folder = dirname(path); folder !== '.'; folder = dirname(folder)) folders.add(folder);
  }
  // Longest first, so children go before their parents.
  for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
    const target = join(root, folder);
    if (existsSync(target) && lstatSync(target).isDirectory() && readdirSync(target).length === 0) rmdirSync(target);
  }
}
