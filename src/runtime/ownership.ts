/** Who may edit what: the contract's Part lines, and where a path really leads. */
import { existsSync, lstatSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { dirname, join, posix, resolve, sep } from 'node:path';
import { differing } from './checks.js';
import { TEST_FILE, within } from './proof.js';
import { runDir, type Run, type Snapshot } from './state.js';

/** These filesystems usually ignore case, so `Src/A.ts` must not get past a rule about `src/a.ts`. */
export const fold = (path: string) => (process.platform === 'win32' || process.platform === 'darwin' ? path.toLowerCase() : path);

/** The path inside the project that a write would land on, or undefined if it lands outside. */
export function inProject(root: string, file: string): string | undefined {
  let path = resolve(root, file);
  // Writing to a link whose target doesn't exist yet creates the target.
  for (let hop = 0; hop < 10 && !existsSync(path) && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink(); hop++) {
    path = resolve(dirname(path), readlinkSync(path));
  }
  const found = within(root, path);
  return found?.replaceAll(sep, '/');
}

/** A file, or a folder ending in `/`. Undefined for anything else, such as a glob or prose. */
function entry(raw: string): string | undefined {
  const quoted = /^`([^`]*)`\.?$/.exec(raw)?.[1];
  const text = (quoted ?? raw.replace(/\.$/, '')).replaceAll('\\', '/').replace(/\/\*\*$/, '/');
  if (/[*?{}`]/.test(text) || (quoted === undefined && /\s/.test(text))) return undefined;
  const path = posix.normalize(text);
  return path === '.' || path === './' || path.startsWith('..') || path.startsWith('/') ? undefined : path;
}

/** A line meant to give a worker its files, however it is dressed up. */
const PART_START = /^[ \t]*(?:#+[ \t]*)?(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:\[[ xX]?\][ \t]*)?[*_]*Part[ \t]+\d/i;
const PART_LINE = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?Part[ \t]+(\d+)[ \t]*:(.*)$/i;

/** A heading with words after the number, such as `## Part 1 criteria`, titles a section. */
const PART_TITLE = /^[ \t]*#+[ \t]*[*_]*Part[ \t]+(\d+)[*_]*[ \t]+[A-Za-z]/i;

/**
 * The paths of each `Part <n>: <path>, <path>` line, read afresh each time. Empty, so nothing is
 * enforced, without a contract or if any such line can't be read: a guess could trap a worker.
 */
export function readParts(root: string, id: string): Map<number, string[]> {
  const parts = new Map<number, string[]>();
  const contract = join(runDir(root, id), 'contract.md');
  if (!existsSync(contract)) return parts;
  // Without its slash, a folder would match no file inside it.
  const folder = (path: string) => {
    try {
      return !path.endsWith('/') && statSync(join(root, path), { throwIfNoEntry: false })?.isDirectory() ? `${path}/` : path;
    } catch {
      // Such as a name too long for the filesystem.
      return path;
    }
  };
  const titled: number[] = [];
  for (const line of readFileSync(contract, 'utf8').split(/\r?\n/)) {
    if (!PART_START.test(line)) continue;
    const title = PART_TITLE.exec(line)?.[1];
    if (title) {
      titled.push(Number(title));
      continue;
    }
    const [, number, list = ''] = PART_LINE.exec(line) ?? [];
    const paths = list.split(',').map((p) => p.trim()).filter(Boolean).map(entry);
    if (!paths.length || paths.includes(undefined)) return new Map();
    parts.set(Number(number), [...(parts.get(Number(number)) ?? []), ...(paths as string[]).map(folder)]);
  }
  // A title for a part with no line of its own may have been meant as that line.
  return titled.every((n) => parts.has(n)) ? parts : new Map();
}

/** `path` is relative to the project, with forward slashes. */
export const owns = (paths: string[], path: string) =>
  paths.map(fold).some((own) => (own.endsWith('/') ? fold(path).startsWith(own) : fold(path) === own));

/** Also true of a nested repository, which Git lists as one path, when a part is inside it. */
export const covers = (paths: string[], path: string) =>
  owns(paths, path) || paths.some((own) => fold(own).startsWith(`${fold(path)}/`));

export const isTest = (path: string) => TEST_FILE.test(fold(path));

/** Tests belong to no part, so what a tester changed in them joins what the gate accepts. */
export function acceptTests(run: Run, touched: Snapshot): void {
  if (!run.snapshot) return;
  for (const [path, hash] of Object.entries(touched)) if (isTest(path)) run.snapshot[path] = hash;
}

/**
 * What testers that haven't stopped, such as interrupted ones, changed, by agent ID.
 * Hashes files, so call it before taking the lock.
 */
export function unswept(root: string, run: Run): Record<string, Snapshot> {
  const testers = Object.entries(run.testing ?? {}).filter(([, tester]) => !tester.swept);
  return Object.fromEntries(testers.map(([id, tester]) => [id, differing(root, run.base, tester.files)]));
}

/** Once each, so later edits aren't taken as theirs. */
export function sweepTests(run: Run, found: Record<string, Snapshot>): void {
  for (const [id, touched] of Object.entries(found)) {
    const tester = run.testing?.[id];
    if (!tester || tester.swept) continue;
    acceptTests(run, touched);
    tester.swept = true;
  }
}
