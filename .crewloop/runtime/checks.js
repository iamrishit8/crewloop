/* eslint-disable */
/** The gate, the diff and the working-tree fingerprint. None of them change Git's index. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
/** Files Crewloop or the orchestrator writes during a run; editing them isn't a code change. */
const CODE_ONLY = ['--', '.', ':(exclude).crewloop', ':(exclude)decisions.md', ':(exclude)learning.md'];
function git(root, args) {
    const result = spawnSync('git', ['--no-optional-locks', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return result.status === 0 ? result.stdout : undefined;
}
const changed = (root) => git(root, ['diff', 'HEAD', ...CODE_ONLY]) ?? git(root, ['diff', ...CODE_ONLY]);
const untracked = (root) => (git(root, ['ls-files', '--others', '--exclude-standard', '-z', ...CODE_ONLY]) ?? '').split('\0').filter(Boolean);
/** Changes whenever the code does. Empty outside a Git repository. */
export function fingerprint(root) {
    const diff = changed(root);
    if (diff === undefined)
        return '';
    const hash = createHash('sha256').update(git(root, ['rev-parse', 'HEAD']) ?? '').update(diff);
    for (const path of untracked(root)) {
        hash.update(path);
        try {
            const file = join(root, path);
            if (lstatSync(file).isFile())
                hash.update(readFileSync(file));
        }
        catch {
            // It vanished while we looked, which the next fingerprint will reflect.
        }
    }
    return hash.digest('hex').slice(0, 16);
}
export function writeDiff(root, target) {
    const diff = changed(root);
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
