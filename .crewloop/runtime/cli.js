/* eslint-disable */
/** Commands the orchestrator runs: node .crewloop/runtime/cli.js <command> */
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fingerprint, runGate, startingPoint, writeDiff } from './checks.js';
import { addDecision, addLesson } from './memory.js';
import { fail, missing, nextStep } from './rules.js';
import { allRuns, currentRun, isOpen, loadSettings, locked, runDir, save } from './state.js';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const session = process.env.CLAUDE_CODE_SESSION_ID ?? '';
const [command, ...args] = process.argv.slice(2);
function open() {
    const run = currentRun(root, session);
    if (!run || !isOpen(run))
        stop('No open run. Start one with: start <trivial|small|full> <name>');
    return run;
}
function stop(message) {
    console.log(message);
    process.exit(1);
}
function update(run, change) {
    return locked(root, () => {
        const fresh = allRuns(root).find((r) => r.id === run.id) ?? run;
        change(fresh);
        fresh.stalls = 0;
        save(root, fresh);
        return fresh;
    });
}
const summary = (run) => `${run.id}: ${run.status}, retries ${run.retries}${run.score === undefined ? '' : `, score ${run.score}`}`;
const next = (run) => console.log(nextStep(run, loadSettings(root), fingerprint(root, run.base)));
function start([tier, name = 'task']) {
    if (tier !== 'trivial' && tier !== 'small' && tier !== 'full')
        stop('Tier must be trivial, small or full.');
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'task';
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
    const run = {
        id: `${stamp}-${slug}`, tier: tier, status: 'active', session, created: Date.now(),
        base: startingPoint(root), retries: 0, passed: {}, failures: [], awaitingFix: false, stalls: 0, rejected: {},
    };
    locked(root, () => {
        for (const old of allRuns(root)) {
            if (isOpen(old) && old.session === session)
                save(root, { ...old, status: 'cancelled' });
        }
        save(root, run);
    });
    console.log(`Run folder: ${relative(root, runDir(root, run.id)).replaceAll('\\', '/')}`);
    if (tier === 'trivial')
        console.log('Make the change, then run: node .crewloop/runtime/cli.js finish');
    else
        console.log('Write contract.md in that folder, then start crewloop-worker.');
}
/** Runs the project's checks and records the result. */
function gate(run) {
    const settings = loadSettings(root);
    const before = fingerprint(root, run.base);
    const { failure, ran } = runGate(root, settings.commands);
    const after = fingerprint(root, run.base);
    return update(run, (fresh) => {
        // Checks may write files of their own; that doesn't undo stages that already passed.
        for (const stage of ['test', 'evaluate']) {
            if (before && fresh.passed[stage] === before)
                fresh.passed[stage] = after;
        }
        if (failure) {
            console.log(failure);
            fail(fresh, settings, [failure]);
            return;
        }
        console.log(ran.length ? `Gate passed: ${ran.join(', ')}.` : 'No check commands configured; gate passed.');
        fresh.passed.gate = after;
        fresh.awaitingFix = false;
        writeDiff(root, join(runDir(root, fresh.id), 'changes.diff'), fresh.base);
    });
}
function finish() {
    let run = open();
    if (run.status === 'paused')
        stop('The run is paused. Resume it first.');
    const before = missing(run, fingerprint(root, run.base)).filter((stage) => stage !== 'gate');
    if (before.length || run.awaitingFix) {
        next(run);
        process.exit(1);
    }
    run = gate(run);
    if (missing(run, fingerprint(root, run.base)).length) {
        next(run);
        process.exit(1);
    }
    run = update(run, (fresh) => void (fresh.status = 'done'));
    const score = run.score === undefined ? '' : `, score ${run.score}`;
    console.log(`Run complete: ${run.tier} tier, ${run.retries} retries${score}.`);
    remember(run);
}
/** Saves what the fixes taught, now that they have passed. */
function remember(run) {
    if (!run.retries)
        return;
    // A later fix in the same area supersedes an earlier one that didn't hold.
    const latest = new Map();
    for (const raw of run.lessons ?? []) {
        const [, area = 'general', text = raw] = /^\[([^\]]+)\]\s*(.+)$/.exec(raw) ?? [];
        latest.set(area.toLowerCase(), text);
    }
    const saved = locked(root, () => [...latest].filter(([area, text]) => addLesson(root, area, text)));
    if (saved.length)
        console.log(`Recorded in learning.md:\n${saved.map(([area, text]) => `- [${area}] ${text}`).join('\n')}`);
    else
        console.log('If a failure taught something reusable, record it: lesson <area> "<one sentence>"');
}
function record(kind, [first, ...rest]) {
    const second = rest.join(' ');
    if (!first || !second)
        stop(`Usage: ${kind} ${kind === 'lesson' ? '<area>' : '"<title>"'} "<${kind === 'lesson' ? 'one sentence' : 'why'}>"`);
    locked(root, () => (kind === 'lesson' ? addLesson(root, first, second) : addDecision(root, first, second)));
    console.log('Recorded.');
}
const commands = {
    start: () => start(args),
    gate: () => next(gate(open())),
    finish,
    lesson: () => record('lesson', args),
    decision: () => record('decision', args),
    status: () => {
        const last = currentRun(root, session);
        if (last && !isOpen(last))
            console.log(summary(last));
        const run = open();
        console.log(summary(run));
        next(run);
    },
    pause: () => next(update(open(), (r) => void (r.status = 'paused'))),
    resume: () => next(update(open(), (r) => void (r.status = 'active'))),
    cancel: () => next(update(open(), (r) => void (r.status = 'cancelled'))),
};
const handler = commands[command ?? ''];
if (!handler)
    stop(`Commands: ${Object.keys(commands).join(', ')}`);
handler();
