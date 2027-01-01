/* eslint-disable */
/**
 * Claude Code hooks. They keep the stages in order, keep agents to their files, record agent
 * reports, hand over the next step and stop a run from ending early. Any internal error lets
 * Claude continue: never trap the user.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { differing, fingerprint, snapshot } from './checks.js';
import { bare, CLI, hasOwnHooks, PLUGIN } from './host.js';
import { relevantLessons } from './memory.js';
import { acceptTests, fold, inProject, isTest, owns, readParts, sweepTests, unswept } from './ownership.js';
import { fail, failedReview, holds, judge, missing, nextStep, unbuilt, warnings } from './rules.js';
import { allRuns, currentRun, isOpen, loadSettings, locked, runDir, runsDir, save } from './state.js';
import { checkBudget } from './tokens.js';
const MAX_REJECTED = 2;
const MAX_STALLS = 3;
const REPORTERS = ['crewloop-worker', 'crewloop-tester', 'crewloop-evaluator'];
const NAMED_FILES = 10;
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
    if (/^\.crewloop(\/|$)/.test(fold(path)))
        return deny("Crewloop agents can't edit anything under .crewloop/.");
    if (event.agent_type === 'crewloop-tester' && !isTest(path)) {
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
        // A budget pause can catch agents still running, so they stay held to their files.
        if (run && (run.status === 'active' || (run.status === 'paused' && run.overBudget)))
            beforeEdit(root, event, run);
        return;
    }
    const agent = event.tool_input?.subagent_type;
    if (!agent?.startsWith('crewloop-'))
        return;
    if (run && (run.status === 'active' || (run.status === 'paused' && run.overBudget))) {
        const settings = loadSettings(root);
        const checked = checkBudget(root, run, settings);
        if (checked.overBudget) {
            deny(warnings(checked) + nextStep(checked, settings, fingerprint(root, run.base)));
            // Just said.
            if (checked.handoff)
                change(root, run.id, (fresh) => void delete fresh.handoff);
            return;
        }
    }
    if (agent === 'crewloop-scout')
        return;
    if (!run || !isOpen(run)) {
        return deny('No Crewloop run is open. Start one first: ' + CLI + ' start <small|solo|full> <name>');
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
/** Records who is running, on what code and what a tester started with, and gives the agent the lessons that match its task. */
function agentStarting(root, event, run) {
    const agent = event.agent_type ?? '';
    const id = event.agent_id ?? agent;
    const found = agent === 'crewloop-tester' ? snapshot(root, run.base) : undefined;
    if (REPORTERS.includes(agent)) {
        const tree = fingerprint(root, run.base);
        // Tells a reviewer's stale code from files the checks wrote meanwhile.
        const files = agent === 'crewloop-evaluator' ? snapshot(root, run.base) : undefined;
        const late = found ? unswept(root, run) : {};
        change(root, run.id, (fresh) => {
            (fresh.started ??= {})[id] = { tree, files };
            (fresh.working ??= {})[id] = agent;
            // Whoever started it has moved on from the last step, but hasn't heard the warnings.
            const { blocked, unread, dropped } = fresh.handoff ?? {};
            if (blocked || unread || dropped)
                fresh.handoff = { blocked, unread, dropped, held: true };
            else
                delete fresh.handoff;
            if (!found)
                return;
            sweepTests(fresh, late);
            (fresh.testing ??= {})[id] = { files: found };
        });
    }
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
    if (!REPORTERS.includes(agent))
        return;
    const id = event.agent_id ?? agent;
    const file = handback(root, id);
    const report = existsSync(file) ? readFileSync(file, 'utf8') : (event.last_assistant_message ?? '');
    rmSync(file, { force: true });
    // Such as one left running by an earlier run.
    const started = run.started?.[id];
    if (!started) {
        change(root, run.id, (fresh) => {
            (fresh.handoff ??= {}).dropped = `A report from a ${agent} that did not start in this run was ignored. Start a new one if its stage is still missing.`;
        });
        return;
    }
    const settings = loadSettings(root);
    let verdict = judge(agent, report, settings);
    // Whatever it edited with, the tester may only have changed tests.
    const before = agent === 'crewloop-tester' ? run.testing?.[id]?.files : undefined;
    const touched = before ? differing(root, run.base, before) : {};
    const source = Object.keys(touched).filter((path) => !isTest(path) && !run.exempt?.includes(path));
    if (source.length) {
        const more = source.length > NAMED_FILES ? ` and ${source.length - NAMED_FILES} more` : '';
        const failure = `tester changed source files: ${source.slice(0, NAMED_FILES).join(', ')}${more}. Ask the user before undoing anything, and never use git checkout or git restore: they destroy uncommitted work`;
        verdict = {
            kind: 'fail',
            failures: [failure, ...(verdict.kind === 'fail' ? verdict.failures : [])],
            notes: verdict.kind === 'pass' || verdict.kind === 'fail' ? verdict.notes : [],
        };
    }
    const tree = fingerprint(root, run.base);
    const parts = agent === 'crewloop-worker' ? [...readParts(root, run.id).keys()] : [];
    const moved = started.files && tree !== started.tree ? Object.keys(differing(root, run.base, started.files)) : undefined;
    const updated = change(root, run.id, (fresh) => {
        // Whether or not the report can be read.
        if (before)
            acceptTests(fresh, touched);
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
            else {
                delete fresh.testing?.[id];
                delete fresh.working?.[id];
                if (fresh.started?.[id])
                    fresh.started[id] = {};
                fresh.handoff = { ...fresh.handoff, unread: true, held: undefined };
            }
            return;
        }
        delete fresh.working?.[id];
        (fresh.handoff ??= {}).blocked ||= verdict.kind === 'blocked' || undefined;
        delete fresh.handoff.held;
        delete fresh.rejected[id];
        delete fresh.testing?.[id];
        if (fresh.started?.[id])
            fresh.started[id] = {};
        fresh.stalls = 0;
        if (verdict.kind === 'blocked') {
            if (agent !== 'crewloop-worker')
                return;
            (fresh.blocks ??= {})[id] = Object.keys(fresh.started ?? {});
            if (parts.length) {
                delete fresh.passed.build;
                fresh.unbuilt = unbuilt(fresh, parts);
            }
            return;
        }
        if (agent === 'crewloop-worker') {
            const lesson = /^\s*LESSON:\s*(.+)$/im.exec(report)?.[1]?.trim();
            // Only a fix after a failure has taught us something.
            if (fresh.retries > 0 && lesson && !/^(none|n\/a|-)\b/i.test(lesson))
                (fresh.lessons ??= []).push(lesson);
            fresh.awaitingFix = false;
            fresh.done = [...new Set([...(fresh.done ?? []), id])];
            // A block ends when its worker reports done, or a later worker does for the same part.
            const claims = fresh.claims ?? {};
            for (const [blocked, earlier] of Object.entries(fresh.blocks ?? {})) {
                const same = claims[blocked] === undefined || claims[id] === undefined || claims[blocked] === claims[id];
                if (blocked === id || (!earlier.includes(id) && same))
                    delete fresh.blocks[blocked];
            }
            fresh.unbuilt = unbuilt(fresh, parts);
            fresh.passed = fresh.unbuilt ? {} : { build: tree };
            return;
        }
        // A solo reviewer's second look at code it failed changes nothing.
        if (agent === 'crewloop-evaluator' && failedReview(fresh, tree))
            return;
        const tester = agent === 'crewloop-tester';
        if (verdict.kind === 'pass') {
            // A pass is for the code the agent started on. A tester's own changes are judged above.
            // Files the checks write don't make a review stale.
            const same = tree === started.tree || moved?.every((path) => fresh.exempt?.includes(path));
            const needs = tester || fresh.tier === 'solo' ? 'gate' : 'test';
            const why = started.tree === undefined
                ? "it isn't known which code it started on"
                : !tester && !same
                    ? 'the code changed while it ran'
                    : // A gate run meanwhile moves the earlier stage onto the code as it is now.
                        !holds(fresh, needs, started.tree) && !((tester || same) && holds(fresh, needs, tree))
                            ? 'the stage before it has not passed'
                            : undefined;
            if (why) {
                fresh.handoff.dropped = `The ${agent} pass doesn't count: ${why}. Run a new one once the stages before it pass.`;
                return;
            }
        }
        delete fresh.handoff.dropped;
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
        else {
            fresh.score = verdict.score;
            fresh.passed.evaluate = tree;
        }
    });
    // The hand-over that follows says so, if this pauses the run.
    if (updated && verdict.kind !== 'invalid')
        checkBudget(root, updated, settings);
}
/** Tells the orchestrator the next step, once, after its agents have reported. */
function handOver(root, event, run) {
    // A run that has just escalated is closed, but the orchestrator still has to hear it.
    const due = (r) => r.handoff && !r.handoff.held && (isOpen(r) || r.status === 'escalated') && !Object.values(r.working ?? {}).includes('crewloop-worker');
    // An event inside a subagent isn't the orchestrator's.
    if (event.agent_id || run.session !== event.session_id || !due(run))
        return;
    const settings = loadSettings(root);
    const tree = fingerprint(root, run.base);
    let step;
    change(root, run.id, (fresh) => {
        if (!due(fresh))
            return;
        step = `Crewloop run ${fresh.id}:\n${warnings(fresh)}${nextStep(fresh, settings, tree)}`;
        delete fresh.handoff;
    });
    if (step)
        reply({ hookSpecificOutput: { hookEventName: event.hook_event_name, additionalContext: step } });
}
function sessionStopping(root, event, run) {
    if (run.status !== 'active' || run.session !== event.session_id)
        return;
    // Agents run in the background, so the session may wait for them.
    if (event.background_tasks?.some((t) => t.status === 'running' && bare(t.agent_type ?? '').startsWith('crewloop-')))
        return;
    const settings = loadSettings(root);
    const tree = fingerprint(root, run.base);
    let warned = '';
    const updated = change(root, run.id, (fresh) => {
        fresh.stalls++;
        if (fresh.stalls > MAX_STALLS) {
            fresh.status = 'paused';
            return;
        }
        // Said in the reason below.
        warned = warnings(fresh);
        delete fresh.handoff;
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
        reason: `Crewloop run ${run.id} is not finished${left.length ? ` (missing: ${left.join(', ')})` : ''}. ${warned}${nextStep(updated, settings, tree)}\nTo ask the user something or stop, first run: ${CLI} pause (or cancel).`,
    });
}
try {
    const event = JSON.parse(readFileSync(0, 'utf8'));
    const root = process.env.CLAUDE_PROJECT_DIR ?? event.cwd;
    if (event.agent_type)
        event.agent_type = bare(event.agent_type);
    const started = event.tool_input?.subagent_type;
    if (started)
        event.tool_input.subagent_type = bare(started);
    // Every edit in the main session comes through here, so it leaves before reading anything.
    const unowned = EDIT_TOOLS.includes(event.tool_name ?? '') && !event.agent_type?.startsWith('crewloop-');
    // A project's own hooks win, so that nothing runs twice.
    if (!unowned && existsSync(join(root, '.crewloop', 'config.json')) && !(PLUGIN && hasOwnHooks(root))) {
        const run = currentRun(root, event.session_id);
        if (event.hook_event_name === 'PreToolUse')
            beforeTool(root, event, run);
        else if (event.hook_event_name === 'UserPromptSubmit' || event.hook_event_name === 'PostToolUse') {
            if (run)
                handOver(root, event, run);
        }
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
