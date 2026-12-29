/**
 * Writes artifacts into a project without destroying the user's work. The manifest
 * remembers what Crewloop wrote, so a file is replaced only if it is still ours.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { Artifact } from './templates.js';

export const MANIFEST = '.crewloop/manifest.json';
const START = '<!-- crewloop:start -->';
const END = '<!-- crewloop:end -->';

export type Action = 'create' | 'update' | 'remove' | 'unchanged' | 'keep';

export interface Change {
  path: string;
  action: Action;
  /** Why a file is being left alone, when that needs the user's attention. */
  reason?: string;
  content?: string;
  /** True when a user's edit is about to be replaced. */
  backup?: boolean;
  hash?: string;
}

/** Ignores line endings, so a Git checkout on Windows doesn't look like an edit. */
const hash = (text: string) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

export function planChanges(root: string, wanted: Artifact[], force = false): Change[] {
  const manifest = readManifest(root);
  const changes = wanted.map((a) => planOne(root, a, manifest[a.path], force));

  // Files we installed before but no longer want, such as a scout that was turned off.
  for (const [path, recorded] of Object.entries(manifest)) {
    if (wanted.some((a) => a.path === path)) continue;
    const current = readInside(root, path);
    if (current === undefined) continue;
    changes.push(
      hash(current) === recorded
        ? { path, action: 'remove' }
        : { path, action: 'keep', reason: 'no longer used, but you edited it', hash: recorded },
    );
  }
  return changes;
}

function planOne(root: string, artifact: Artifact, recorded: string | undefined, force: boolean): Change {
  const { path, kind } = artifact;
  const current = readInside(root, path);
  if (kind === 'block') return planBlock(path, current, artifact.content, recorded, force);
  if (kind === 'hooks') return planHooks(path, current, artifact.content);

  const content = artifact.content;
  const tracked = kind === 'owned' ? hash(content) : undefined;
  if (current === undefined) return { path, action: 'create', content, hash: tracked };
  if (kind === 'seed') return { path, action: 'unchanged' };
  if (hash(current) === hash(content)) return { path, action: 'unchanged', hash: tracked };
  if (kind === 'config' || hash(current) === recorded) {
    return { path, action: 'update', content, hash: tracked };
  }
  if (force) return { path, action: 'update', content, hash: tracked, backup: true };
  return { path, action: 'keep', reason: 'differs from ours', hash: recorded };
}

function planBlock(
  path: string,
  current: string | undefined,
  block: string,
  recorded: string | undefined,
  force: boolean,
): Change {
  const tracked = hash(block);
  if (current === undefined) return { path, action: 'create', content: block + '\n', hash: tracked };

  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  const local = block.replace(/\n/g, eol);
  const start = current.indexOf(START);
  const end = current.indexOf(END);

  if (start === -1 && end === -1) {
    const gap = current === '' ? '' : current.endsWith(eol) ? eol : eol + eol;
    return { path, action: 'update', content: current + gap + local + eol, hash: tracked };
  }
  if (start === -1 || end < start || current.indexOf(START, start + 1) !== -1) {
    return { path, action: 'keep', reason: 'its crewloop markers are broken', hash: recorded };
  }

  const existing = current.slice(start, end + END.length);
  if (hash(existing) === tracked) return { path, action: 'unchanged', hash: tracked };
  const content = current.slice(0, start) + local + current.slice(end + END.length);
  if (hash(existing) === recorded) return { path, action: 'update', content, hash: tracked };
  if (force) return { path, action: 'update', content, hash: tracked, backup: true };
  return { path, action: 'keep', reason: 'you edited the crewloop section', hash: recorded };
}

type HookGroups = Record<string, { hooks?: { args?: string[] }[] }[]>;
const isOurs = (hook: { args?: string[] }) => hook.args?.some((a) => a.includes('.crewloop/runtime/')) ?? false;

/** Swaps in our hooks and leaves every other setting and hook as it was. */
function planHooks(path: string, current: string | undefined, wanted: string): Change {
  let settings: { hooks?: HookGroups } = {};
  if (current !== undefined && current.trim() !== '') {
    try {
      settings = JSON.parse(current) as typeof settings;
      if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) throw new Error();
    } catch {
      return { path, action: 'keep', reason: 'not valid JSON, so the hooks are NOT installed. Fix it and rerun' };
    }
  }
  const before = JSON.stringify(settings);
  const hooks: HookGroups = { ...settings.hooks };
  for (const [event, groups] of Object.entries(JSON.parse(wanted) as HookGroups)) {
    const theirs = (hooks[event] ?? []).flatMap((group) => {
      const rest = (group.hooks ?? []).filter((h) => !isOurs(h));
      if (rest.length === (group.hooks ?? []).length) return [group];
      return rest.length ? [{ ...group, hooks: rest }] : [];
    });
    hooks[event] = [...theirs, ...groups];
  }
  const merged = { ...settings, hooks };
  if (current !== undefined && JSON.stringify(merged) === before) return { path, action: 'unchanged' };
  const content = JSON.stringify(merged, null, 2) + '\n';
  return { path, action: current === undefined ? 'create' : 'update', content };
}

export function applyChanges(root: string, changes: Change[]): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const manifest: Record<string, string> = {};

  for (const change of changes) {
    const target = join(root, change.path);
    if (change.backup) {
      const copy = join(root, '.crewloop', 'backups', stamp, change.path);
      mkdirSync(dirname(copy), { recursive: true });
      copyFileSync(target, copy);
    }
    if (change.action === 'remove') rmSync(target);
    else if (change.content !== undefined) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, change.content);
    }
    if (change.hash) manifest[change.path] = change.hash;
  }

  const text = JSON.stringify({ version: 1, files: manifest }, null, 2) + '\n';
  mkdirSync(join(root, '.crewloop'), { recursive: true });
  writeFileSync(join(root, MANIFEST), text);
}

/** Reads a project file, refusing paths that lead outside the project. */
export function readInside(root: string, path: string): string | undefined {
  const target = join(root, path);
  let existing = target;
  while (!existsSync(existing)) existing = dirname(existing);
  const offset = relative(realpathSync(root), realpathSync(existing));
  if (offset === '..' || offset.startsWith('..' + sep) || isAbsolute(offset)) {
    throw new Error(`${path} points outside the project, so Crewloop won't touch it.`);
  }
  return existsSync(target) ? readFileSync(target, 'utf8') : undefined;
}

function readManifest(root: string): Record<string, string> {
  const text = readInside(root, MANIFEST);
  if (text === undefined) return {};
  try {
    const files = (JSON.parse(text) as { files?: Record<string, string> }).files ?? {};
    // The manifest drives deletion, so never trust a path that climbs out.
    return Object.fromEntries(
      Object.entries(files).filter(([p]) => !isAbsolute(p) && !p.split(/[\\/]/).includes('..')),
    );
  } catch {
    return {};
  }
}
