/* eslint-disable */
/** Proof of a fix: the changed tests must fail on the code the run started from. */
import { chmodSync, constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { changed, git, runChecks } from './checks.js';
export const TEST_FILE = /(^|\/)(test|tests|spec|__tests__)\/|\.(test|spec)\.[^/]*$|_test\.[^/]*$|(^|\/)test_[^/]*\.py$/;
/** Ignored by Git but needed to run tests, so the old copy gets its own. */
const DEPENDENCIES = ['node_modules', '.venv', 'vendor'];
const inconclusive = (why) => ({ kind: 'inconclusive', why });
const present = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
/** A symlink in the old code must not lead a write or a delete out of the copy. */
function inside(copy, path) {
    let folder = dirname(path);
    while (!existsSync(folder))
        folder = dirname(folder);
    return `${realpathSync(folder)}${sep}`.startsWith(`${realpathSync(copy)}${sep}`);
}
/** Writes the starting commit into `copy` through an index of its own. */
function exportTo(top, base, index, copy) {
    const env = { GIT_INDEX_FILE: index };
    // A split index would write its shared part into the repository.
    const own = (args) => git(top, ['-c', 'core.splitIndex=false', ...args], env) !== undefined;
    return own(['read-tree', base]) && own(['checkout-index', '-a', '-f', `--prefix=${copy.replaceAll('\\', '/')}/`]);
}
/** Where a path really leads, whether or not all of it exists. */
export function real(path) {
    // The native form also restores the stored letter case and Windows long names.
    if (existsSync(path))
        return realpathSync.native(path);
    return dirname(path) === path ? path : join(real(dirname(path)), basename(path));
}
/** `path` as seen from `root`, or undefined if outside it. Folders are matched by identity, not spelling. */
export function within(root, path) {
    const wanted = statSync(root, { bigint: true });
    const tail = [];
    for (let at = real(path);; at = dirname(at)) {
        const found = existsSync(at) ? statSync(at, { bigint: true }) : undefined;
        if (found?.dev === wanted.dev && found.ino === wanted.ino)
            return tail.join(sep);
        if (dirname(at) === at)
            return undefined;
        tail.unshift(basename(at));
    }
}
/** Makes `to` the link `from` is, leading into the copy where `from` leads into the repository by name. */
function relink(from, to, top, copy) {
    let target = readlinkSync(from);
    if (isAbsolute(target)) {
        const inRepo = within(top, target);
        if (inRepo !== undefined)
            target = join(copy, inRepo);
    }
    const folder = statSync(resolve(dirname(from), target), { throwIfNoEntry: false })?.isDirectory();
    // rmSync refuses a link that leads to a folder.
    if (present(to))
        unlinkSync(to);
    try {
        // A junction needs no special rights on Windows, and the type is ignored elsewhere.
        symlinkSync(target, to, folder ? 'junction' : 'file');
    }
    catch {
        // Windows may refuse a file link. Leaving it out is safe.
    }
}
/** Copies a file or folder into the old copy, so that nothing there leads back to the original. */
function copyInto(from, to, top, copy, deadline) {
    const links = [];
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to, {
        recursive: true,
        mode: constants.COPYFILE_FICLONE,
        verbatimSymlinks: true,
        filter: (source, destination) => {
            if (Date.now() > deadline)
                throw new Error('time ran out while copying files');
            if (!lstatSync(source).isSymbolicLink())
                return true;
            links.push([source, destination]);
            return false;
        },
    });
    for (const [source, destination] of links)
        relink(source, destination, top, copy);
}
/** Copied, never linked: a test command may reinstall or delete them. */
function copyDependencies(top, copy, deadline) {
    const ignored = git(top, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']) ?? '';
    for (const path of ignored.split('\0').map((p) => p.replace(/\/$/, ''))) {
        const target = join(copy, path);
        if (!DEPENDENCIES.includes(basename(path)) || present(target) || !inside(copy, target))
            continue;
        if (!statSync(join(top, path), { throwIfNoEntry: false })?.isDirectory())
            continue;
        // The folder itself may be a link.
        copyInto(realpathSync(join(top, path)), target, top, copy, deadline);
    }
}
/** Committed links with an absolute path would lead back to the working tree. */
function relinkTracked(top, base, copy) {
    for (const entry of (git(top, ['ls-tree', '-r', '-z', base]) ?? '').split('\0')) {
        if (!entry.startsWith('120000 '))
            continue;
        const link = join(copy, entry.slice(entry.indexOf('\t') + 1));
        // With core.symlinks off, Git writes a plain file.
        if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink())
            relink(link, link, top, copy);
    }
}
/** Folders copied or left read-only would stop the delete. Links are not followed. */
function unlock(folder) {
    chmodSync(folder, 0o700);
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (entry.isDirectory())
            unlock(join(folder, entry.name));
    }
}
function remove(temp) {
    const drop = () => rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
    try {
        try {
            drop();
        }
        catch {
            unlock(temp);
            drop();
        }
    }
    catch {
        console.log(`Could not remove the temporary folder: ${temp}`);
    }
}
/** Call only after the gate passed: that is the "passes on the new code" half. */
export function prove(root, base, command, budget) {
    const deadline = Date.now() + budget;
    if (!base)
        return inconclusive('the run has no Git starting point');
    if (!command)
        return inconclusive('no test command is configured');
    const tests = changed(root, base)?.filter((path) => TEST_FILE.test(path));
    if (!tests)
        return inconclusive('the changed files could not be listed');
    const [kept, removed] = [true, false].map((exists) => tests.filter((path) => present(join(root, path)) === exists));
    if (!kept.length)
        return { kind: 'failed', why: 'No test was added or changed: add a test that fails without the fix.' };
    let temp;
    try {
        const top = git(root, ['rev-parse', '--show-toplevel'])?.trim();
        const prefix = git(root, ['rev-parse', '--show-prefix'])?.trim();
        if (top === undefined || prefix === undefined)
            return inconclusive('the old code could not be exported');
        temp = mkdtempSync(join(tmpdir(), 'crewloop-proof-'));
        const copy = join(temp, 'tree');
        mkdirSync(copy);
        if (!exportTo(top, base, join(temp, 'index'), copy))
            return inconclusive('the old code could not be exported');
        const project = join(copy, prefix);
        if (!existsSync(project))
            return inconclusive('the project folder did not exist when the run started');
        relinkTracked(top, base, copy);
        copyDependencies(top, copy, deadline);
        const run = () => runChecks(project, { test: command }, deadline - Date.now()).failed[0];
        const control = run();
        if (control) {
            return inconclusive(control.completed ? 'the tests fail on the old code even without the new ones' : 'the tests on the old code did not finish');
        }
        // Removals first, so that a path can change between file and folder.
        for (const path of [...removed, ...kept]) {
            const target = join(project, path);
            if (!inside(copy, target))
                return inconclusive(`${path} leads outside the old copy`);
            rmSync(target, { recursive: true, force: true });
            if (removed.includes(path))
                continue;
            copyInto(join(root, path), target, top, copy, deadline);
        }
        const failure = run();
        if (!failure) {
            return { kind: 'failed', why: `The changed tests also pass without the fix (${kept.join(', ')}): add a test that fails without the fix.` };
        }
        return failure.completed ? { kind: 'proven' } : inconclusive('the new tests on the old code did not finish');
    }
    catch (error) {
        return inconclusive(error instanceof Error ? error.message : String(error));
    }
    finally {
        if (temp)
            remove(temp);
    }
}
