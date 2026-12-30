/* eslint-disable */
/**
 * Claude Code hooks. They keep the stages in order, keep agents to their files, record agent
 * reports and stop a run from ending early. Any internal error lets Claude continue: never trap the user.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fingerprint } from './checks.js';
import { relevantLessons } from './memory.js';
import { inProject, owns, readParts } from './ownership.js';
import { TEST_FILE } from './proof.js';
import { fail, failedReview, holds, judge, missing, nextStep } from './rules.js';
import { allRuns, currentRun, isOpen, loadSettings, locked, runDir, runsDir, save } from './state.js';
const MAX_REJECTED = 2;
const MAX_STALLS = 3;
const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit'];
const reply = (value) => void process.stdout.write(JSON.stringify(value));
const deny = (reason) => reply({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
/** Where auto mode's report waits until the agent stops. */
const handback = (root, agent) => join(runsDir(root), `.report-${agent.replace(/[^\w-]/g, '')}`);
function change(root, id, edit) {
    return locked(root, () => {
        const run = allRuns(root).find((r) => r.id === id);
        if (!run)
            return undefined;
        edit(run);
        save(root, run);
        return run;
    });
}
/** Keeps workers to their part and the tester to tests. Shell commands are not covered. */
function beforeEdit(root, event, run) {
    const file = event.tool_input?.file_path ?? event.tool_input?.notebook_path;
    const path = file ? inProject(root, file) : undefined;
    if (path === undefined)
        return;
    if (path === '.crewloop' || path.startsWith('.crewloop/'))
        return deny("Crewloop agents can't edit anything under .crewloop/.");
    if (event.agent_type === 'crewloop-tester' && !TEST_FILE.test(path)) {
        return deny('The tester may edit only test files: under test/, tests/, spec/ or __tests__/, or named *.test.*, *.spec.*, *_test.* or test_*.py. Report source problems instead.');
    }
    const id = event.agent_id;
    if (event.agent_type !== 'crewloop-worker' || !id)
        return;
    const parts = readParts(root, run.id);
    if (!parts.size)
        return;
    const holding = [...parts.keys()].filter((n) => owns(parts.get(n), path));
    let claim = run.claims?.[id];
    // A path listed in two parts doesn't say which one is this worker's.
    if (!parts.has(claim) && holding.length === 1) {
        change(root, run.id, (fresh) => {
            const claims = (fresh.claims ??= {});
            if (!parts.has(claims[id]))
                claims[id] = holding[0];
            claim = claims[id];
        });
    }
    const own = parts.get(claim);
    if (own ? owns(own, path) : holding.length)
        return;
    const allowed = own ? own.join(', ') : [...parts].map(([n, paths]) => `Part ${n}: ${paths.join(', ')}`).join('; ');
    deny(`${path} is outside your part. You may edit only: ${allowed}. If you need another file, report "STATUS: blocked".`);
}
function beforeTool(root, event, run) {
    if (event.tool_name === 'SubagentHandback') {
        if (run && event.agent_type?.startsWith('crewloop-') && event.agent_id) {
            writeFileSync(handback(root, event.agent_id), event.tool_input?.message ?? '');
        }
        return;
    }
    if (EDIT_TOOLS.includes(event.tool_name ?? '')) {
        if (run?.status === 'active')
            beforeEdit(root, event, run);
        return;
    }
    const agent = event.tool_input?.subagent_type;
    if (!agent?.startsWith('crewloop-') || agent === 'crewloop-scout')
        return;
    if (!run || !isOpen(run)) {
        return deny('No Crewloop run is open. Start one first: node .crewloop/runtime/cli.js start <small|solo|full> <name>');
    }
    const settings = loadSettings(root);
    const tree = fingerprint(root, run.base);
    const step = () => nextStep(run, settings, tree);
    if (run.status !== 'active')
        return deny(step());
    const solo = run.tier === 'solo';
    if (solo && agent !== 'crewloop-evaluator')
        return deny(`Solo runs have no ${agent}: you write the code. ${step()}`);
    if (agent === 'crewloop-worker') {
        const model = settings.models.finalRetry.model;
        if (run.awaitingFix && run.retries >= settings.maxRetries && event.tool_input?.model !== model) {
            return deny(`This is the last retry. Start the worker with model "${model}".`);
        }
        return;
    }
    const needs = agent === 'crewloop-tester' || solo ? 'gate' : 'test';
    if (run.awaitingFix || !holds(run, needs, tree) || (solo && failedReview(run, tree)))
        deny(`Too early for ${agent}. ${step()}`);
}
/** Gives a starting agent only the lessons that match its task. */
function agentStarting(root, event, run) {
    const contract = join(runDir(root, run.id), 'contract.md');
    if (!existsSync(contract))
        return;
    const lessons = relevantLessons(root, [readFileSync(contract, 'utf8'), ...run.failures].join('\n'));
    if (!lessons.length)
        return;
    reply({
        hookSpecificOutput: {
            hookEventName: 'SubagentStart',
            additionalContext: `Lessons from earlier runs in this project:\n${lessons.join('\n')}`,
        },
    });
}
function agentStopped(root, event, run) {
    const agent = event.agent_type ?? '';
    if (!['crewloop-worker', 'crewloop-tester', 'crewloop-evaluator'].includes(agent))
        return;
    const id = event.agent_id ?? agent;
    const file = handback(root, id);
    const report = existsSync(file) ? readFileSync(file, 'utf8') : (event.last_assistant_message ?? '');
    rmSync(file, { force: true });
    const settings = loadSettings(root);
    const verdict = judge(agent, report, settings);
    const tree = fingerprint(root, run.base);
    change(root, run.id, (fresh) => {
        if (verdict.kind === 'invalid') {
            const times = (fresh.rejected[id] ?? 0) + 1;
            fresh.rejected[id] = times;
            // After enough tries, let it stop. The stage stays unpassed.
            if (times <= MAX_REJECTED) {
                reply({
                    decision: 'block',
                    reason: `Crewloop can't accept your report: ${verdict.problem}. Send the complete report again in the required format.`,
                });
            }
            return;
        }
        delete fresh.rejected[id];
        fresh.stalls = 0;
        if (verdict.kind === 'blocked')
            return;
        if (agent === 'crewloop-worker') {
            const lesson = /^\s*LESSON:\s*(.+)$/im.exec(report)?.[1]?.trim();
            // Only a fix after a failure has taught us something.
            if (fresh.retries > 0 && lesson && !/^(none|n\/a|-)\b/i.test(lesson))
                (fresh.lessons ??= []).push(lesson);
            fresh.awaitingFix = false;
            fresh.passed = { build: tree };
            return;
        }
        (fresh.notes ??= {})[agent === 'crewloop-tester' ? 'test' : 'evaluate'] = verdict.notes ?? [];
        if (verdict.kind === 'fail') {
            fresh.score = verdict.score ?? fresh.score;
            fail(fresh, settings, agent === 'crewloop-tester' ? 'test' : 'evaluate', verdict.failures, tree);
        }
        else if (agent === 'crewloop-tester') {
            fresh.passed.test = tree;
            // New tests haven't been through the gate yet.
            if (verdict.testsAdded)
                delete fresh.passed.gate;
        }
        else if (!failedReview(fresh, tree)) {
            fresh.score = verdict.score;
            fresh.passed.evaluate = tree;
        }
    });
}
function sessionStopping(root, event, run) {
    if (run.status !== 'active' || run.session !== event.session_id)
        return;
    // Agents run in the background, so the session may wait for them.
    if (event.background_tasks?.some((t) => t.status === 'running' && t.agent_type?.startsWith('crewloop-')))
        return;
    const settings = loadSettings(root);
    const tree = fingerprint(root, run.base);
    const updated = change(root, run.id, (fresh) => {
        fresh.stalls++;
        if (fresh.stalls > MAX_STALLS)
            fresh.status = 'paused';
    });
    if (!updated)
        return;
    if (updated.status === 'paused') {
        reply({ systemMessage: `Crewloop paused run ${run.id}: it is not finished. Ask Claude to resume or cancel it.` });
        return;
    }
    const left = missing(updated, tree);
    reply({
        decision: 'block',
        reason: `Crewloop run ${run.id} is not finished${left.length ? ` (missing: ${left.join(', ')})` : ''}. ${nextStep(updated, settings, tree)}\nTo ask the user something or stop, first run: node .crewloop/runtime/cli.js pause (or cancel).`,
    });
}
try {
    const event = JSON.parse(readFileSync(0, 'utf8'));
    const root = process.env.CLAUDE_PROJECT_DIR ?? event.cwd;
    // Every edit in the main session comes through here, so it leaves before reading anything.
    const unowned = EDIT_TOOLS.includes(event.tool_name ?? '') && !event.agent_type?.startsWith('crewloop-');
    if (!unowned && existsSync(join(root, '.crewloop', 'config.json'))) {
        const run = currentRun(root, event.session_id);
        if (event.hook_event_name === 'PreToolUse')
            beforeTool(root, event, run);
        else if (run && isOpen(run)) {
            if (event.hook_event_name === 'SubagentStart')
                agentStarting(root, event, run);
            else if (event.hook_event_name === 'SubagentStop')
                agentStopped(root, event, run);
            else if (event.hook_event_name === 'Stop')
                sessionStopping(root, event, run);
        }
    }
}
catch (error) {
    console.error(`crewloop hook: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
}
