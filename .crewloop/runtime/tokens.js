/* eslint-disable */
/**
 * Token use, read from Claude Code's transcripts, and the budget a run may spend. The format is
 * internal to Claude Code, so anything unexpected is skipped, not trusted.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { bare } from './host.js';
import { allRuns, locked, save } from './state.js';
export const MAIN = 'orchestrator';
/** The model calls of a run up to `end`, in its chat and any it was resumed from. */
export function runCalls(run, end = Infinity, read = new Map()) {
    const chats = [...(run.earlier ?? []), { session: run.session, until: end }];
    let from = run.created;
    return chats.flatMap(({ session, until }) => {
        const start = from;
        from = until + 1;
        if (!session)
            return [];
        if (!read.has(session))
            read.set(session, readSession(session));
        return read.get(session).filter((call) => call.time >= start && call.time <= until);
    });
}
/** What counts towards the budget: everything but cache reads. 0 when nothing can be read. */
export function tokensUsed(run) {
    try {
        return runCalls(run).reduce((sum, call) => sum + call.input + call.cacheWrite + call.output, 0);
    }
    catch {
        return 0;
    }
}
/** The configured budget, or 0 when it is off or unusable. */
export function budgetOf({ tokenBudget }) {
    return typeof tokenBudget === 'number' && Number.isInteger(tokenBudget) && tokenBudget > 0 ? tokenBudget : 0;
}
/** Pauses an active run that has used more than it may. Takes the lock, so don't call it inside one. */
export function checkBudget(root, run, settings) {
    const budget = budgetOf(settings);
    // Without a budget, no transcript is read.
    if (!budget || run.status !== 'active')
        return run;
    const limit = Math.max(budget, run.allowance ?? 0);
    const used = tokensUsed(run);
    if (used <= limit)
        return run;
    return locked(root, () => {
        const fresh = allRuns(root).find((r) => r.id === run.id) ?? run;
        if (fresh.status !== 'active')
            return fresh;
        fresh.status = 'paused';
        fresh.overBudget = { used, limit };
        save(root, fresh);
        return fresh;
    });
}
/** Every model call of one chat, including its agents'. */
function readSession(session) {
    // The ID comes from a file in the project, so it must not name a path.
    if (!/^[\w-]+$/.test(session))
        return [];
    const projects = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects');
    // Found by session ID, so it doesn't matter how Claude Code names the project folders.
    const folder = list(projects)
        .map((name) => join(projects, name))
        .find((path) => existsSync(join(path, `${session}.jsonl`)));
    if (!folder)
        return [];
    const calls = readTranscript(join(folder, `${session}.jsonl`), MAIN);
    const agents = join(folder, session, 'subagents');
    for (const file of list(agents).filter((name) => name.endsWith('.jsonl'))) {
        const meta = parse(read(join(agents, file.replace(/\.jsonl$/, '.meta.json'))));
        const type = typeof meta?.agentType === 'string' ? bare(meta.agentType) : 'other agent';
        calls.push(...readTranscript(join(agents, file), type));
    }
    return calls;
}
function readTranscript(path, agent) {
    // A reply is written once per content block; only the last line has its final count.
    const calls = new Map();
    for (const line of read(path).split('\n')) {
        const entry = parse(line);
        const message = entry?.message;
        if (entry?.type !== 'assistant' || !message?.usage || typeof message.id !== 'string')
            continue;
        const { id, model, usage } = message;
        if (typeof model !== 'string' || model.startsWith('<'))
            continue;
        const number = (key) => (typeof usage[key] === 'number' ? usage[key] : 0);
        calls.set(id, {
            agent,
            model,
            time: calls.get(id)?.time ?? Date.parse(String(entry.timestamp)),
            calls: 1,
            input: number('input_tokens'),
            cacheWrite: number('cache_creation_input_tokens'),
            cacheRead: number('cache_read_input_tokens'),
            output: number('output_tokens'),
        });
    }
    return [...calls.values()];
}
function list(folder) {
    try {
        return readdirSync(folder);
    }
    catch {
        return [];
    }
}
function read(path) {
    try {
        return readFileSync(path, 'utf8');
    }
    catch {
        return '';
    }
}
function parse(text) {
    try {
        const value = JSON.parse(text);
        return typeof value === 'object' && value !== null ? value : undefined;
    }
    catch {
        return undefined;
    }
}
