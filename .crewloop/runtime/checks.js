/* eslint-disable */
/** The gate, the diff and the working-tree fingerprint. None of them change Git's index. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
/** Files Crewloop or the orchestrator writes during a run; editing them isn't a code change. */
const CODE_ONLY = ['--', '.', ':(exclude).crewloop', ':(exclude)decisions.md', ':(exclude)learning.md'];
function git(root, args) {
    const result = spawnSync('git', ['--no-optional-locks', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return result.status === 0 ? result.stdout : undefined;
}
/** What a run starts from: HEAD, or the empty tree before the first commit. Unset outside Git. */
export function startingPoint(root) {
    if (git(root, ['rev-parse', '--is-inside-work-tree']) === undefined)
        return undefined;
    const head = git(root, ['rev-parse', '--verify', 'HEAD']) ?? git(root, ['hash-object', '-t', 'tree', '--stdin']);
    return head?.trim();
}
/** The run's starting commit, so work committed during a run is still compared. */
const since = (root, base) => base && git(root, ['rev-parse', '--verify', `${base}^{tree}`]) !== undefined ? base : startingPoint(root);
/** Submodules always count, whatever `diff.ignoreSubmodules` says. */
const DIFF = ['diff', '--ignore-submodules=none'];
const untracked = (root) => (git(root, ['ls-files', '--others', '--exclude-standard', '-z', ...CODE_ONLY]) ?? '').split('\0').filter(Boolean);
/** What a path holds now, however Git currently records it. */
function content(root, path) {
    try {
        const file = join(root, path);
        const stat = lstatSync(file);
        if (stat.isSymbolicLink())
            return `link ${readlinkSync(file)}`;
        if (stat.isDirectory()) {
            // A file replaced by a directory is gone, and what is inside is listed separately.
            if (!existsSync(join(file, '.git')))
                return 'deleted';
            // A submodule or nested repository: its own state, which committing it here doesn't change.
            return `repo ${git(file, ['rev-parse', 'HEAD']) ?? ''}${git(file, ['status', '--porcelain']) ?? ''}`;
        }
        return Buffer.concat([Buffer.from(stat.mode & 0o100 ? 'executable ' : 'file '), readFileSync(file)]);
    }
    catch {
        return 'deleted';
    }
}
/** Changes whenever the code does, but not when it is only committed. Empty outside a Git repository. */
export function fingerprint(root, base) {
    const from = since(root, base);
    if (!from)
        return '';
    const names = git(root, [...DIFF, '--name-only', '-z', '--no-renames', '--relative', from, ...CODE_ONLY]);
    if (names === undefined)
        return '';
    const hash = createHash('sha256');
    // An untracked nested repository is listed as `dir/`, and as `dir` once committed.
    const paths = [...names.split('\0').filter(Boolean), ...untracked(root)].map((path) => path.replace(/\/$/, ''));
    for (const path of [...new Set(paths)].sort()) {
        const data = content(root, path);
        // The length keeps one file's bytes from reading as the next entry.
        hash.update(`${path}\0${data.length}\0`).update(data);
    }
    return hash.digest('hex').slice(0, 16);
}
export function writeDiff(root, target, base) {
    const from = since(root, base);
    const diff = from ? git(root, [...DIFF, from, ...CODE_ONLY]) : undefined;
    const text = diff === undefined
        ? 'Not a Git repository. See the FILES lines in the worker reports.\n'
        : `${diff}\nNew files (read them directly):\n${untracked(root).join('\n') || 'none'}\n`;
    writeFileSync(target, text);
}
/**
 * Runs the configured commands, stopping at the first failure. They share one time budget, kept under
 * the 10 minute tool timeout so that a slow gate reports a failure instead of being killed.
 */
export function runGate(root, commands, budget = 540_000) {
    const ran = [];
    const deadline = Date.now() + budget;
    for (const name of new Set(['typecheck', 'lint', 'test', ...Object.keys(commands)])) {
        const command = commands[name];
        if (!command)
            continue;
        const timeout = deadline - Date.now();
        // spawnSync reads 0 as no timeout.
        if (timeout <= 0)
            return { ran, failure: `${name} failed (${command}):\nNot run: the gate's time budget ran out.` };
        ran.push(name);
        const result = spawnSync(command, {
            cwd: root,
            shell: true,
            encoding: 'utf8',
            timeout,
            // SIGTERM can be ignored, which would overrun the budget.
            killSignal: 'SIGKILL',
            maxBuffer: 64 * 1024 * 1024,
            env: { ...process.env, CI: 'true', FORCE_COLOR: '0' },
        });
        // A check that traps the timeout signal can still exit 0.
        if (result.error || result.status !== 0) {
            const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n');
            const why = result.error ? `\n${result.error.message}` : '';
            return { ran, failure: `${name} failed (${command}):\n${output.slice(-40).join('\n').slice(-4000)}${why}` };
        }
    }
    return { ran };
}
