/**
 * Writes artifacts into a project without destroying the user's work. The manifest
 * remembers what Crewloop wrote, so a file is replaced only if it is still ours.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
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
    // No final newline is added to a file that had none, so removal can restore it exactly.
    const open = current !== '' && !current.endsWith(eol);
    const gap = current === '' ? '' : open ? eol + eol : eol;
    return { path, action: 'update', content: current + gap + local + (open ? '' : eol), hash: tracked };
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
const isOurs = (hook: { args?: unknown }) =>
  Array.isArray(hook.args) && hook.args.some((a) => String(a).includes('.crewloop/runtime/'));

/** Swaps in our hooks and leaves every other setting and hook as it was. */
function planHooks(path: string, current: string | undefined, wanted: string): Change {
  const settings = parseSettings(current);
  if (!settings) {
    const reason = 'not valid JSON or its hooks are malformed, so the hooks are NOT installed. Fix it and rerun';
    return { path, action: 'keep', reason };
  }
  const before = JSON.stringify(settings);
  const hooks: HookGroups = { ...settings.hooks };
  for (const [event, groups] of Object.entries(JSON.parse(wanted) as HookGroups)) {
    // Compare only our hooks, so the user can add theirs in any order.
    if (JSON.stringify(onlyOurs(hooks[event] ?? [])) === JSON.stringify(groups)) continue;
    hooks[event] = [...withoutOurs(hooks[event] ?? []), ...groups];
  }
  const merged = { ...settings, hooks };
  if (current !== undefined && JSON.stringify(merged) === before) return { path, action: 'unchanged' };
  return { path, action: current === undefined ? 'create' : 'update', content: toJson(merged, current) };
}

type Settings = { hooks?: HookGroups };

/** Returns undefined when the file can't be safely rewritten. */
export function parseSettings(current: string | undefined): Settings | undefined {
  if (current === undefined || current.trim() === '') return {};
  try {
    const settings = JSON.parse(current) as unknown;
    if (isObject(settings) && (settings.hooks === undefined || isHooks(settings.hooks))) return settings;
  } catch {
    // Reported by the caller.
  }
  return undefined;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The shape we walk: events holding lists of groups, each with an optional list of hooks. */
const isHooks = (hooks: unknown) =>
  isObject(hooks) &&
  Object.values(hooks).every(
    (groups) =>
      Array.isArray(groups) &&
      groups.every(
        (group) =>
          isObject(group) &&
          (group.hooks === undefined || (Array.isArray(group.hooks) && group.hooks.every(isObject))),
      ),
  );

const toJson = (value: unknown, current: string | undefined) => {
  const indent = current?.match(/^[ \t]+(?=\S)/m)?.[0] ?? 2;
  const text = JSON.stringify(value, null, indent) + '\n';
  return current?.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text;
};

/** Drops our hooks, and any group that held nothing else. */
const withoutOurs = (groups: HookGroups[string]) =>
  groups.flatMap((group) => {
    const rest = (group.hooks ?? []).filter((h) => !isOurs(h));
    if (rest.length === (group.hooks ?? []).length) return [group];
    return rest.length ? [{ ...group, hooks: rest }] : [];
  });

const onlyOurs = (groups: HookGroups[string]) =>
  groups.flatMap((group) => {
    const ours = (group.hooks ?? []).filter(isOurs);
    return ours.length ? [{ ...group, hooks: ours }] : [];
  });

export const hasHook = (groups: HookGroups[string] | undefined) =>
  groups?.some((group) => group.hooks?.some(isOurs)) ?? false;

/**
 * Plans taking Crewloop out of a project: only files we wrote and still recognise,
 * our own hooks and our own section. `force` also removes edited ones, with a backup.
 */
export function planRemoval(root: string, installed: Artifact[], force = false): Change[] {
  const manifest = readManifest(root);
  const byPath = new Map(installed.map((a) => [a.path, a]));
  const paths = new Set([...byPath.keys(), ...Object.keys(manifest)]);

  return [...paths].flatMap((path): Change[] => {
    const current = readInside(root, path);
    if (current === undefined) return [];
    const artifact = byPath.get(path);
    const recorded = manifest[path];
    if (artifact?.kind === 'hooks') return removeHooks(root, path, current);
    if (artifact?.kind === 'block') return removeBlock(root, path, current, artifact.content, recorded, force);
    if (artifact?.kind === 'config') return [{ path, action: 'remove' }];

    const found = hash(current);
    if (found === recorded || (artifact && found === hash(artifact.content))) return [{ path, action: 'remove' }];
    if (artifact?.kind === 'seed') return [{ path, action: 'keep', reason: 'it has your notes' }];
    if (!recorded) return [{ path, action: 'keep', reason: 'not recorded as ours' }];
    if (force) return [{ path, action: 'remove', backup: true }];
    return [{ path, action: 'keep', reason: 'you edited it' }];
  });
}

/** Deleting a link would leave our text in the file it points to, so edit through it instead. */
const isLink = (root: string, path: string) => lstatSync(join(root, path)).isSymbolicLink();

function removeHooks(root: string, path: string, current: string): Change[] {
  const settings = parseSettings(current);
  if (!settings) {
    throw new Error(`${path} is not valid JSON or its hooks are malformed, so nothing was removed. Fix it and rerun.`);
  }
  const hooks: HookGroups = { ...settings.hooks };
  let found = false;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!hasHook(groups)) continue;
    found = true;
    const rest = withoutOurs(groups);
    if (rest.length) hooks[event] = rest;
    else delete hooks[event];
  }
  if (!found) return [];
  const next: Settings = { ...settings, hooks };
  if (Object.keys(hooks).length === 0) delete next.hooks;
  if (Object.keys(next).length === 0 && !isLink(root, path)) return [{ path, action: 'remove' }];
  return [{ path, action: 'update', content: toJson(next, current) }];
}

function removeBlock(
  root: string,
  path: string,
  current: string,
  block: string,
  recorded: string | undefined,
  force: boolean,
): Change[] {
  const start = current.indexOf(START);
  const end = current.indexOf(END);
  if (start === -1 && end === -1) return [];
  if (start === -1 || end < start || current.indexOf(START, start + 1) !== -1) {
    return [{ path, action: 'keep', reason: 'its crewloop markers are broken' }];
  }
  const found = hash(current.slice(start, end + END.length));
  const edited = found !== recorded && found !== hash(block);
  if (edited && !force) return [{ path, action: 'keep', reason: 'you edited the crewloop section' }];

  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  let before = current.slice(0, start);
  const after = current.slice(end + END.length);
  const rest = after.startsWith(eol) ? after.slice(eol.length) : after;
  // Take back the blank line we added above the section.
  if (rest === '' && before.endsWith(eol + eol)) {
    before = before.slice(0, -eol.length * (after === '' ? 2 : 1));
  }
  const content = before + rest;
  if (content === '' && !isLink(root, path)) {
    return [{ path, action: 'remove', backup: edited }];
  }
  return [{ path, action: 'update', content, backup: edited }];
}

export function applyChanges(root: string, changes: Change[]): void {
  writeFiles(root, changes);
  const manifest = Object.fromEntries(changes.flatMap((c) => (c.hash ? [[c.path, c.hash]] : [])));
  const text = JSON.stringify({ version: 1, files: manifest }, null, 2) + '\n';
  mkdirSync(join(root, '.crewloop'), { recursive: true });
  writeFileSync(join(root, MANIFEST), text);
}

/** Carries out a plan, copying any edited file aside before touching it. */
export function writeFiles(root: string, changes: Change[]): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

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
  }
}

/** Reads a project file, refusing paths that lead outside the project. */
export function readInside(root: string, path: string): string | undefined {
  const target = checkInside(root, path);
  return existsSync(target) ? readFileSync(target, 'utf8') : undefined;
}

/** Returns the full path, refusing one that resolves outside the project. */
export function checkInside(root: string, path: string): string {
  const target = join(root, path);
  let existing = destination(resolve(target));
  while (!existsSync(existing)) existing = dirname(existing);
  const offset = relative(realpathSync.native(root), realpathSync.native(existing));
  if (offset === '..' || offset.startsWith('..' + sep) || isAbsolute(offset)) {
    throw new Error(`${path} points outside the project, so Crewloop won't touch it.`);
  }
  return target;
}

/**
 * Where a write to `path` would land. Links are followed one part at a time, as one whose target
 * doesn't exist yet looks absent, and writing through it creates the target.
 */
function destination(path: string, from = '', seen = { links: 0 }): string {
  const top = parse(path).root;
  let at = top || from;
  for (const part of path.slice(top.length).split(sep === '/' ? '/' : /[\\/]/)) {
    if (part === '..') at = dirname(at);
    else if (part !== '' && part !== '.') {
      const next = join(at, part);
      const link = linkTarget(next);
      if (link === undefined) at = next;
      // A loop leads nowhere, so nothing can be written through it.
      else if (++seen.links > 40) throw new Error(`${path} is a loop of links, so Crewloop won't touch it.`);
      else at = destination(link, at, seen);
    }
  }
  return at;
}

function linkTarget(path: string): string | undefined {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : undefined;
  } catch {
    return undefined;
  }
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
