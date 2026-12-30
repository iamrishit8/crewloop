/** Who may edit what: the contract's Part lines, and where a path really leads. */
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { real } from './proof.js';
import { runDir } from './state.js';

/** These filesystems usually ignore case, so `Src/A.ts` must not get past a rule about `src/a.ts`. */
const fold = (path: string) => (process.platform === 'win32' || process.platform === 'darwin' ? path.toLowerCase() : path);

/** The path inside the project that a write would land on, or undefined if it lands outside. */
export function inProject(root: string, file: string): string | undefined {
  let path = resolve(root, file);
  // Writing to a link whose target doesn't exist yet creates the target.
  for (let hop = 0; hop < 10 && !existsSync(path) && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink(); hop++) {
    path = resolve(dirname(path), readlinkSync(path));
  }
  const within = relative(fold(realpathSync(root)), fold(real(path)));
  if (within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) return undefined;
  return within.replaceAll(sep, '/');
}

/** A file, or a folder ending in `/`. Undefined for anything else, such as a glob or prose. */
function entry(raw: string): string | undefined {
  const quoted = /^`([^`]*)`\.?$/.exec(raw)?.[1];
  const text = (quoted ?? raw.replace(/\.$/, '')).replaceAll('\\', '/').replace(/\/\*\*$/, '/');
  if (/[*?{}`]/.test(text) || (quoted === undefined && /\s/.test(text))) return undefined;
  const path = posix.normalize(text);
  return path === '.' || path === './' || path.startsWith('..') || path.startsWith('/') ? undefined : path;
}

/**
 * The paths of each `Part <n>: <path>, <path>` line, read afresh each time. Empty, so nothing is
 * enforced, without a contract or if any such line can't be read: a guess could trap a worker.
 */
export function readParts(root: string, id: string): Map<number, string[]> {
  const parts = new Map<number, string[]>();
  const contract = join(runDir(root, id), 'contract.md');
  if (!existsSync(contract)) return parts;
  const lines = readFileSync(contract, 'utf8').matchAll(/^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?Part[ \t]+(\d+)[ \t]*:(.*)$/gim);
  for (const [, number, list] of lines) {
    const paths = list!.split(',').map((p) => p.trim()).filter(Boolean).map(entry);
    if (!paths.length || paths.includes(undefined)) return new Map();
    parts.set(Number(number), [...(parts.get(Number(number)) ?? []), ...(paths as string[])]);
  }
  return parts;
}

/** `path` comes from `inProject`. */
export const owns = (paths: string[], path: string) =>
  paths.map(fold).some((own) => (own.endsWith('/') ? path.startsWith(own) : path === own));
