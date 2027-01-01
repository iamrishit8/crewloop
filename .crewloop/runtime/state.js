/* eslint-disable */
/**
 * Run state on disk. This folder is copied into users' projects, so it may import
 * only Node built-ins and its own files.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export const runsDir = (root) => join(root, '.crewloop', 'runs');
export const runDir = (root, id) => join(runsDir(root), id);
export function loadSettings(root) {
    return JSON.parse(readFileSync(join(root, '.crewloop', 'config.json'), 'utf8'));
}
export function save(root, run) {
    const file = join(runDir(root, run.id), 'state.json');
    mkdirSync(runDir(root, run.id), { recursive: true });
    if (!isOpen(run))
        run.ended ??= Date.now();
    writeFileSync(`${file}.tmp`, JSON.stringify(run, null, 2));
    renameSync(`${file}.tmp`, file);
}
export function allRuns(root) {
    if (!existsSync(runsDir(root)))
        return [];
    return readdirSync(runsDir(root))
        .flatMap((id) => {
        try {
            return [JSON.parse(readFileSync(join(runDir(root, id), 'state.json'), 'utf8'))];
        }
        catch {
            return [];
        }
    })
        .sort((a, b) => b.created - a.created);
}
export const isOpen = (run) => run.status === 'active' || run.status === 'paused';
/**
 * This chat's newest open run, or else its newest. An open one wins, as a run resumed from another
 * chat may be older than one already closed here. Without a session ID, all runs count.
 */
export function currentRun(root, session) {
    const own = allRuns(root).filter((run) => !session || !run.session || run.session === session);
    return own.find(isOpen) ?? own[0];
}
const STALE_LOCK = 10_000;
/** Parallel workers finish at the same moment, so updates take a lock. */
export function locked(root, work) {
    const lock = join(runsDir(root), '.lock');
    mkdirSync(runsDir(root), { recursive: true });
    const began = Date.now();
    for (;;) {
        try {
            mkdirSync(lock);
            break;
        }
        catch (error) {
            // Longer than a lock takes to count as left behind.
            if (Date.now() - began > STALE_LOCK + 5_000)
                throw error;
            // A crashed process leaves the lock behind.
            const held = statSync(lock, { throwIfNoEntry: false });
            if (held && Date.now() - held.mtimeMs > STALE_LOCK)
                rmSync(lock, { recursive: true, force: true });
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
        }
    }
    try {
        return work();
    }
    finally {
        rmSync(lock, { recursive: true, force: true });
    }
}
