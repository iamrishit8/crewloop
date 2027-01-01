/* eslint-disable */
/** Commands the orchestrator runs: node .crewloop/runtime/cli.js <command>, or the plugin's copy of it. */
import { lstatSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUDGET, differing, fingerprint, runChecks, runGate, snapshot, startingPoint, writeDiff } from './checks.js';
import { agentName, CLI, PLUGIN, projectRoot, setUp } from './host.js';
import { addDecision, addLesson } from './memory.js';
import { covers, readParts, sweepTests, unswept } from './ownership.js';
import { prove } from './proof.js';
import { fail, missing, nextStep, unbuilt, warnings } from './rules.js';
import { allRuns, currentRun, isOpen, loadSettings, locked, runDir, save } from './state.js';
import { budgetOf, checkBudget, tokensUsed } from './tokens.js';
const root = PLUGIN ? projectRoot(process.cwd()) : join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const session = process.env.CLAUDE_CODE_SESSION_ID ?? '';
const [command, ...args] = process.argv.slice(2);
function open() {
    const run = currentRun(root, session);
    if (!run || !isOpen(run))
        stop('No open run. Start one with: start <trivial|small|solo|full> <name>');
    return run;
}
function stop(message) {
    console.log(message);
    process.exit(1);
}
/** This chat's open run, or else the newest paused one of any chat, which status, resume and cancel act on. */
function reach(doing) {
    const own = currentRun(root, session);
    if (own && isOpen(own))
        return own;
    const paused = allRuns(root).find((r) => r.status === 'paused');
    if (!paused)
        return open();
    if (paused.session !== session)
        console.log(`${doing} run ${paused.id}, started in another chat.`);
    return paused;
}
function update(run, change) {
    return locked(root, () => {
        const fresh = allRuns(root).find((r) => r.id === run.id) ?? run;
        change(fresh);
        fresh.stalls = 0;
        // Every command using this prints the next step itself.
        delete fresh.handoff;
        save(root, fresh);
        return fresh;
    });
}
/** Clears a pending hand-over. Unlike other commands, this is not progress. */
function heard(run) {
    locked(root, () => {
        const fresh = allRuns(root).find((r) => r.id === run.id) ?? run;
        delete fresh.handoff;
        save(root, fresh);
    });
}
const summary = (run) => `${run.id}: ${run.status}, retries ${run.retries}${run.score === undefined ? '' : `, score ${run.score}`}`;
// The plugin's commands work from any folder of the project, so its paths do too.
const folder = (id) => relative(PLUGIN ? process.cwd() : root, runDir(root, id)).replaceAll('\\', '/');
const next = (run) => console.log(nextStep(run, loadSettings(root), fingerprint(root, run.base)));
/** The next step, unless the run has just gone over its token budget. */
const budgeted = (run) => next(checkBudget(root, run, loadSettings(root)));
function resume() {
    const run = reach('Resuming');
    const budget = budgetOf(loadSettings(root));
    next(update(run, (fresh) => {
        if (session && fresh.session && fresh.session !== session) {
            (fresh.earlier ??= []).push({ session: fresh.session, until: Date.now() });
            fresh.session = session;
        }
        // One more budget on top of what is already used.
        if (fresh.overBudget && budget)
            fresh.allowance = tokensUsed(fresh) + budget;
        delete fresh.overBudget;
        fresh.status = 'active';
    }));
}
function start(words) {
    const [tier, name = 'task'] = words.filter((word) => word !== '--fix');
    if (tier !== 'trivial' && tier !== 'small' && tier !== 'solo' && tier !== 'full')
        stop('Tier must be trivial, small, solo or full.');
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'task';
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
    try {
        const created = PLUGIN ? setUp(root) : undefined;
        if (created)
            console.log(created);
    }
    catch (error) {
        stop(error.message);
    }
    const { commands } = loadSettings(root);
    const base = startingPoint(root);
    const owned = tier === 'small' || tier === 'full';
    const untouched = snapshot(root, base);
    const { passed, failed } = runChecks(root, commands);
    const broken = failed.filter((f) => f.completed);
    // Includes checks the time budget never reached, which `failed` doesn't list.
    const unfinished = Object.keys(commands).filter((n) => commands[n] && !passed.includes(n) && !broken.some((f) => f.name === n));
    const run = {
        id: `${stamp}-${slug}`, tier: tier, fix: words.includes('--fix') || undefined, status: 'active', session, created: Date.now(),
        base, snapshot: owned ? snapshot(root, base) : undefined,
        exempt: untouched && Object.keys(differing(root, base, untouched)), baseline: broken.map((f) => f.name), retries: 0, passed: {}, failures: [], awaitingFix: false, stalls: 0, rejected: {},
    };
    locked(root, () => {
        for (const old of allRuns(root)) {
            if (isOpen(old) && old.session === session)
                save(root, { ...old, status: 'cancelled' });
        }
        save(root, run);
    });
    console.log(`Run folder: ${folder(run.id)}`);
    if (broken.length) {
        writeFileSync(join(runDir(root, run.id), 'baseline.log'), `${broken.map((f) => f.report).join('\n\n')}\n`);
        console.log(`Already failing before this run: ${run.baseline?.join(', ')}. Output: ${folder(run.id)}/baseline.log`);
    }
    if (unfinished.length)
        console.log(`Could not finish: ${unfinished.join(', ')}. The gate will fail unless they can run to the end.`);
    if (tier === 'trivial')
        console.log(`Make the change, then run: ${CLI} finish`);
    else if (tier === 'solo')
        console.log(`Write contract.md (no Parts) in that folder, make the change yourself, then run: ${CLI} gate`);
    else
        console.log(`Write contract.md in that folder, then start ${agentName('worker')}.`);
}
/** The files changed since `start` that no part owns. None without readable parts. */
function strays(run) {
    if (!run.snapshot)
        return [];
    const parts = [...readParts(root, run.id).values()].flat();
    if (!parts.length)
        return [];
    const exempt = new Set(run.exempt);
    return Object.keys(differing(root, run.base, run.snapshot)).filter((path) => !exempt.has(path) && !covers(parts, path));
}
const strayed = (paths) => `Changed outside every part:\n${paths.join('\n')}\nAdd them to a part in contract.md, or ask the user before undoing anything. Never use git checkout or git restore: they destroy uncommitted work.`;
const modified = (path) => lstatSync(join(root, path), { throwIfNoEntry: false })?.mtimeMs;
/** The contract may have gained or lost parts since the last worker reported. */
function rebuilt(run) {
    const parts = [...readParts(root, run.id).keys()];
    if (!isOpen(run) || !run.done?.length)
        return run;
    const tree = fingerprint(root, run.base);
    return locked(root, () => {
        const fresh = allRuns(root).find((r) => r.id === run.id) ?? run;
        fresh.unbuilt = unbuilt(fresh, parts);
        if (fresh.unbuilt)
            delete fresh.passed.build;
        else
            fresh.passed.build ??= tree;
        save(root, fresh);
        return fresh;
    });
}
/** Runs the project's checks and records the result. */
function gate(run, budget) {
    const settings = loadSettings(root);
    if ((run.tier === 'small' || run.tier === 'full') && !readParts(root, run.id).size) {
        console.log('Warning: file ownership is not enforced. contract.md needs lines like "Part 1: src/a.ts, src/api/".');
    }
    const before = fingerprint(root, run.base);
    if (run.testing) {
        const late = unswept(root, run);
        run = update(run, (fresh) => sweepTests(fresh, late));
    }
    const outside = strays(run);
    const untouched = snapshot(root, run.base);
    const suspects = (run.suspects ?? []).map((path) => [path, modified(path)]);
    // Strays the checks may have written themselves can only be told apart by running the checks.
    const blocked = outside.some((path) => !run.suspects?.includes(path));
    const checks = blocked
        ? { failure: strayed(outside), passed: [], excused: [] }
        : runGate(root, settings.commands, budget, run.baseline);
    const made = untouched ? Object.keys(differing(root, run.base, untouched)) : [];
    // Written again, even with the same content: a second time, it is the checks' own writing.
    const written = suspects.filter(([path, before]) => made.includes(path) || modified(path) !== before).map(([path]) => path);
    const left = outside.filter((path) => !written.includes(path));
    const { passed, excused } = checks;
    const failure = checks.failure ?? (left.length ? strayed(left) : undefined);
    const after = fingerprint(root, run.base);
    return update(run, (fresh) => {
        // Workers are done by now, so an interrupted one can't hold back later steps.
        delete fresh.working;
        // Files the checks are known to write. Anything else that changed meanwhile may be an edit.
        const unknown = made.filter((path) => !fresh.exempt?.includes(path));
        const unexplained = unknown.filter((path) => !written.includes(path));
        if (written.length)
            fresh.exempt = [...new Set([...(fresh.exempt ?? []), ...written])];
        if (unexplained.length)
            fresh.suspects = [...new Set([...(fresh.suspects ?? []), ...unexplained])];
        // Once a check passes, breaking it again is this run's doing.
        fresh.baseline = fresh.baseline?.filter((name) => !passed.includes(name));
        if (excused.length) {
            console.log(`Still failing, as before this run: ${excused.join(', ')}. If the task was to fix that, it isn't fixed.`);
        }
        // Checks may write files of their own; that doesn't undo stages that already passed or failed.
        const held = ['test', 'evaluate'].filter((stage) => before && fresh.passed[stage] === before);
        if (!unexplained.length) {
            for (const stage of held)
                fresh.passed[stage] = after;
            const reviewed = fresh.failedOn?.evaluate;
            if (before && reviewed?.tree === before)
                reviewed.tree = after;
        }
        else if (held.length && before !== after) {
            console.log(`The earlier ${held.join(' and ')} pass no longer counts.`);
        }
        if (failure) {
            console.log(failure);
            if (unexplained.length)
                console.log(`Also changed while the checks ran: ${unexplained.join(', ')}.`);
            fail(fresh, settings, 'gate', [failure], before);
            if (fresh.failedOn?.gate)
                fresh.failedOn.gate.tree = after;
            return;
        }
        // Nothing failed, so no retry is used, but the checks may not have seen the code as it is now.
        if (unexplained.length) {
            delete fresh.passed.gate;
            console.log(`Changed while the checks ran: ${unexplained.join(', ')}. The gate has not passed: run it again. If your checks write a new file name each time, add them to .gitignore.`);
            return;
        }
        if (passed.length)
            console.log(`Gate passed: ${passed.join(', ')}.`);
        else
            console.log(excused.length ? 'Gate passed, though no check did.' : 'No check commands configured; gate passed.');
        fresh.passed.gate = after;
        fresh.awaitingFix = false;
        const note = excused.length
            ? `Still failing since before this run: ${excused.join(', ')}. The gate cannot catch new breakage in them, so compare with ${folder(fresh.id)}/baseline.log.`
            : undefined;
        writeDiff(root, join(runDir(root, fresh.id), 'changes.diff'), fresh.base, note);
    });
}
function finish() {
    let run = open();
    // Finishing costs no more tokens, so a budget pause doesn't stop it.
    if (run.status === 'paused' && !run.overBudget)
        stop('The run is paused. Resume it first.');
    const before = missing(run, fingerprint(root, run.base)).filter((stage) => stage !== 'gate');
    if (before.length || run.awaitingFix) {
        next(run);
        process.exit(1);
    }
    // The gate and the proof share one budget.
    const deadline = Date.now() + BUDGET;
    run = gate(run, deadline - Date.now());
    if (missing(run, fingerprint(root, run.base)).length) {
        budgeted(run);
        process.exit(1);
    }
    const unproven = proof(run, deadline);
    run = update(run, (fresh) => void (fresh.status = 'done'));
    const score = run.score === undefined ? '' : `, score ${run.score}`;
    console.log(`Run complete: ${run.tier} tier, ${run.retries} retries${score}.`);
    const notes = [...(run.notes?.test ?? []), ...(run.notes?.evaluate ?? []), ...unproven];
    if (notes.length)
        console.log(`Minor issues not fixed:\n${notes.map((n) => `- ${n}`).join('\n')}`);
    remember(run);
}
/** Sends a fix back if its tests don't show it. Returns what to list when nothing could be shown. */
function proof(run, deadline) {
    if (run.tier !== 'small' && !(run.fix && run.tier !== 'trivial'))
        return [];
    if (run.skipProof) {
        console.log(`Proof of the fix skipped: ${run.skipProof}`);
        return [];
    }
    const settings = loadSettings(root);
    // Still in the baseline means the gate excused it, so the new code doesn't pass.
    const result = run.baseline?.includes('test')
        ? { kind: 'inconclusive', why: 'the test check was failing before this run and still is' }
        : prove(root, run.base, settings.commands.test, deadline - Date.now());
    if (result.kind === 'proven') {
        console.log('Fix proven: the new tests fail on the old code.');
        return [];
    }
    if (result.kind === 'failed') {
        console.log(result.why);
        const tree = fingerprint(root, run.base);
        budgeted(update(run, (fresh) => fail(fresh, settings, 'proof', [result.why], tree)));
        process.exit(1);
    }
    const note = `No proof of the fix: ${result.why}.`;
    console.log(note);
    return [note];
}
function skipProof([flag, ...words]) {
    const reason = words.join(' ').trim();
    if (flag !== '--skip' || !reason)
        stop('Usage: prove --skip "<reason>"');
    next(update(open(), (run) => {
        run.skipProof = reason;
        // A failed proof no longer needs a fix.
        if (run.caught?.at(-1)?.stage === 'proof')
            run.awaitingFix = false;
    }));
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
    gate: () => {
        const run = rebuilt(open());
        // Running the gate clears the hand-over, so keep what it had yet to say.
        const unsaid = warnings(run);
        const gated = gate(run);
        process.stdout.write(unsaid);
        budgeted(gated);
    },
    finish,
    prove: () => skipProof(args),
    lesson: () => record('lesson', args),
    decision: () => record('decision', args),
    status: () => {
        const last = currentRun(root, session);
        if (last && !isOpen(last)) {
            console.log(summary(last));
            // An escalation still waiting to be handed over is said here instead.
            if (last.handoff) {
                process.stdout.write(warnings(last));
                next(last);
                heard(last);
            }
        }
        const run = rebuilt(reach('Showing'));
        console.log(summary(run));
        process.stdout.write(warnings(run));
        next(run);
        // Printed here, so the hooks needn't repeat it.
        if (run.handoff)
            heard(run);
    },
    pause: () => next(update(open(), (r) => void (r.status = 'paused'))),
    resume,
    cancel: () => next(update(reach('Cancelling'), (r) => void (r.status = 'cancelled'))),
};
const handler = commands[command ?? ''];
if (!handler)
    stop(`Commands: ${Object.keys(commands).join(', ')}`);
handler();
