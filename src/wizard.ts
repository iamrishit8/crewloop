/** The interactive questions. Every answer starts at the current or detected value. */
import * as p from '@clack/prompts';
import { LIMITS, PROFILE_MODELS, type Config, type Profile } from './config.js';

export class Cancelled extends Error {}

/** Turns Ctrl+C at any prompt into a single exit path. */
function answer<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) throw new Cancelled();
  return value as Exclude<T, symbol>;
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ value: from + i, label: String(from + i) }));

export async function ask(current: Config): Promise<Config> {
  const workers = answer(
    await p.select({
      message: 'Maximum workers building in parallel?',
      options: range(LIMITS.workers.min, LIMITS.workers.max),
      initialValue: current.workers,
    }),
  );
  const scout = answer(
    await p.confirm({
      message: 'Add a scout? A low-cost agent that finds relevant files.',
      initialValue: current.scout,
    }),
  );
  const profile = answer(
    await p.select<Profile>({
      message: 'Model profile?',
      options: [
        { value: 'balanced', label: 'Balanced', hint: 'Sonnet builds and tests, Opus evaluates' },
        { value: 'economy', label: 'Economy', hint: 'Haiku tests, Sonnet evaluates' },
        { value: 'quality', label: 'Quality', hint: 'Opus builds and evaluates' },
      ],
      initialValue: current.profile,
    }),
  );
  const passScore = answer(
    await p.text({
      message: `Score needed to pass (${LIMITS.passScore.min}-${LIMITS.passScore.max})?`,
      initialValue: String(current.passScore),
      validate: (value) => {
        const score = Number(value);
        const { min, max } = LIMITS.passScore;
        return Number.isInteger(score) && score >= min && score <= max
          ? undefined
          : `Enter a whole number from ${min} to ${max}.`;
      },
    }),
  );
  const maxRetries = answer(
    await p.select({
      message: 'Retries before asking you?',
      options: range(LIMITS.maxRetries.min, LIMITS.maxRetries.max),
      initialValue: current.maxRetries,
    }),
  );

  const commands = { ...current.commands };
  for (const [key, label] of [['test', 'Test'], ['lint', 'Lint'], ['typecheck', 'Type-check']] as const) {
    const value = answer(
      await p.text({
        message: `${label} command? Leave empty to skip.`,
        initialValue: commands[key],
      }),
    );
    commands[key] = (value ?? '').trim();
  }

  return {
    ...current,
    workers,
    scout,
    profile,
    passScore: Number(passScore),
    maxRetries,
    commands,
    // Keep hand-edited models unless the profile changes.
    models: profile === current.profile ? current.models : structuredClone(PROFILE_MODELS[profile]),
  };
}

export async function confirmWrite(message = 'Write these changes?'): Promise<boolean> {
  return answer(await p.confirm({ message }));
}
