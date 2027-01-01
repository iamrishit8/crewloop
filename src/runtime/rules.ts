/** What counts as passing, and what has to happen next. */
import { agentName, CLI } from './host.js';
import type { Caught, Run, Settings, Stage } from './state.js';

export const REQUIRED: Record<Run['tier'], Stage[]> = {
  trivial: ['gate'],
  small: ['build', 'gate', 'test'],
  solo: ['gate', 'evaluate'],
  full: ['build', 'gate', 'test', 'evaluate'],
};

/** A stage counts only if the code hasn't changed since. An empty fingerprint means no Git. */
export const holds = (run: Run, stage: Stage, tree: string) =>
  run.passed[stage] !== undefined && (stage === 'build' || !tree || run.passed[stage] === tree);

export const missing = (run: Run, tree: string) =>
  REQUIRED[run.tier].filter((stage) => !holds(run, stage, tree));

/**
 * Why the contract's parts aren't all built, if they aren't. A worker that used no edit tool on one
 * part only can't be told apart, so it counts for any part.
 */
export function unbuilt({ claims = {}, done = [], blocks = {} }: Run, parts: number[]): string | undefined {
  if (!parts.length) return;
  const part = (id: string) => (parts.includes(claims[id]!) ? claims[id] : undefined);
  // A block in a part the contract no longer lists is moot.
  if (Object.keys(blocks).some((id) => claims[id] === undefined || part(id) !== undefined)) return 'A worker is still blocked';
  const built = new Set(done.map(part));
  const left = parts.filter((n) => !built.has(n));
  if (left.length > done.filter((id) => part(id) === undefined).length) {
    return `No worker has reported done for ${left.map((n) => `Part ${n}`).join(', ')}`;
  }
}

export function nextStep(run: Run, settings: Settings, tree: string): string {
  if (run.status === 'done') return 'The run is complete.';
  if (run.status === 'cancelled') return 'The run was cancelled.';
  if (run.status === 'paused' && run.overBudget) {
    const [used, limit] = [run.overBudget.used, run.overBudget.limit].map((n) => n.toLocaleString('en-US'));
    const finish = run.awaitingFix || missing(run, tree).length ? '' : `\nEvery stage has passed, so you can still run: ${CLI} finish`;
    return `Paused: this run has used ${used} tokens, over its budget of ${limit}. Ask the user whether to continue: ${CLI} resume (allows one more budget) or ${CLI} cancel.${finish}`;
  }
  if (run.status === 'paused') return `Paused. Continue with: ${CLI} resume`;
  if (run.status === 'escalated') {
    return 'Out of retries. Stop and tell the user what was tried and what still fails.';
  }
  const list = (failures: string[]) => failures.map((f) => `- ${f}`).join('\n');
  if (run.awaitingFix && run.tier === 'solo') return `Fix these yourself, then run: ${CLI} gate\n${list(run.failures)}`;
  if (run.awaitingFix) {
    const { model, effort } = settings.models.finalRetry;
    const who =
      run.retries >= settings.maxRetries
        ? `Last retry: start a new ${agentName('worker')} with model "${model}" and effort "${effort}"`
        : 'Resume the same worker with SendMessage';
    return `${who}. Send it only these failures:\n${list(run.failures)}`;
  }
  switch (missing(run, tree)[0]) {
    case 'build':
      return `${run.unbuilt ? `${run.unbuilt}. ` : ''}Start ${agentName('worker')} with the contract path and its part number.`;
    case 'gate':
      return `Run: ${CLI} gate`;
    case 'test':
      return `Start ${agentName('tester')} with the contract.md and changes.diff paths.`;
    case 'evaluate':
      if (failedReview(run, tree)) {
        return `The review already failed this code. Change it to fix these, then run: ${CLI} gate\n${list(run.failedOn!.evaluate!.failures)}`;
      }
      return `Start ${agentName('evaluator')} with the contract.md and changes.diff paths.`;
    default:
      return `Check each acceptance criterion yourself, then run: ${CLI} finish`;
  }
}

/** What the orchestrator has yet to hear about its agents, to put before the next step. */
export function warnings({ handoff }: Run): string {
  const blocked = handoff?.blocked
    ? "A worker reported it was blocked. Don't start it again unchanged: fix what its report names, or pause and ask the user.\n"
    : '';
  const unread = handoff?.unread ? "An agent's report couldn't be read, so it counts for nothing.\n" : '';
  return blocked + unread + (handoff?.dropped ? `${handoff.dropped}\n` : '');
}

/** A solo reviewer doesn't get a second look at code it failed. Always false without Git. */
export const failedReview = (run: Run, tree: string) => tree !== '' && run.failedOn?.evaluate?.tree === tree;

/** Records one failed attempt, found on `tree`. Repeat checks before a fix don't use up retries. */
export function fail(run: Run, settings: Settings, stage: Caught['stage'], failures: string[], tree: string): void {
  run.failures = failures;
  delete run.passed.gate;
  delete run.passed.test;
  delete run.passed.evaluate;
  // No worker reports a fix in a solo run, so there changed code is what makes a failure new.
  // Not for the proof: reaching it again costs another review, so each time counts towards the limit.
  const byTree = run.tier === 'solo' && tree !== '' && stage !== 'proof';
  const repeated = byTree ? run.failedOn?.[stage]?.tree === tree : run.awaitingFix;
  if (run.tier === 'solo') (run.failedOn ??= {})[stage] = { tree, failures };
  if (repeated) return;
  (run.caught ??= []).push({ stage, failures });
  // Trivial runs have no worker to wait for, so each failed check counts.
  run.awaitingFix = run.tier !== 'trivial';
  if (run.retries >= settings.maxRetries) run.status = 'escalated';
  else run.retries++;
}

const WEIGHTS = { criteria: 0.4, correctness: 0.25, quality: 0.2, security: 0.15 };

export type Verdict =
  | { kind: 'invalid'; problem: string }
  | { kind: 'blocked' }
  | { kind: 'pass'; score?: number; testsAdded?: boolean; notes?: string[] }
  | { kind: 'fail'; failures: string[]; score?: number; notes?: string[] };

export function judge(agent: string, report: string, settings: Settings): Verdict {
  if (agent === 'crewloop-worker') {
    const status = /^\s*STATUS:\s*(done|blocked)\b/im.exec(report)?.[1]?.toLowerCase();
    if (!status) return { kind: 'invalid', problem: 'it has no "STATUS: done" or "STATUS: blocked" line' };
    return status === 'done' ? { kind: 'pass' } : { kind: 'blocked' };
  }

  const data = json(report);
  if (!data) return { kind: 'invalid', problem: 'it has no readable JSON block' };

  if (agent === 'crewloop-tester') {
    const { verdict, failures, tests_added: added } = data;
    if ((verdict !== 'pass' && verdict !== 'fail') || !Array.isArray(failures)) {
      return { kind: 'invalid', problem: 'it needs "verdict" and a "failures" list' };
    }
    // Anything not marked minor is serious, and only serious failures use a retry.
    const minor = (failure: unknown) => (failure as { severity?: unknown } | null)?.severity === 'minor';
    const serious = failures.filter((failure) => !minor(failure));
    const minors = failures.filter(minor);
    const notes = said(minors);
    if (serious.length === 0 && (verdict === 'pass' || minors.length)) {
      return { kind: 'pass', testsAdded: Array.isArray(added) && added.length > 0, notes };
    }
    return { kind: 'fail', failures: texts(serious.length ? serious : ['the tester reported a failure']), notes };
  }

  const { unmet, critical, fixes } = data;
  const ratings = Object.keys(WEIGHTS).map((key) => data[key]);
  if (!ratings.every((r) => typeof r === 'number' && r >= 0 && r <= 100) || !Array.isArray(unmet) || !Array.isArray(critical)) {
    return { kind: 'invalid', problem: 'it needs four ratings from 0 to 100, "unmet" and "critical"' };
  }
  const total = Object.values(WEIGHTS).reduce((sum, weight, i) => sum + weight * (ratings[i] as number), 0);
  const score = Math.round(total * 10) / 10;
  if (score >= settings.passScore && unmet.length === 0 && critical.length === 0) {
    return { kind: 'pass', score, notes: said(Array.isArray(fixes) ? fixes : []) };
  }

  const failures = [
    ...unmet.map((c) => `criterion ${String(c)} is not met`),
    ...texts(critical),
    ...texts(Array.isArray(fixes) ? fixes : []),
  ];
  return { kind: 'fail', score, failures: failures.length ? failures : [`score ${score} is below ${settings.passScore}`] };
}

/** The last JSON object in the report, fenced or bare. */
function json(report: string): Record<string, unknown> | undefined {
  const fenced = [...report.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1] as string);
  const bare = report.slice(report.indexOf('{'), report.lastIndexOf('}') + 1);
  for (const text of [...fenced.reverse(), bare]) {
    try {
      const value: unknown = JSON.parse(text);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {
      // Try the next candidate.
    }
  }
  return undefined;
}

/** Notes with no text would list as empty bullets. */
const said = (items: unknown[]) => texts(items).filter((text) => text.trim());

function texts(items: unknown[]): string[] {
  return items.slice(0, 8).map((item) => {
    const text =
      typeof item === 'string'
        ? item
        : Object.entries(item ?? {})
            .flatMap(([key, value]) => (key !== 'severity' && value ? [value] : []))
            .join(' | ');
    return text.slice(0, 300);
  });
}
