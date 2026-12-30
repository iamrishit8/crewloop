/** `crewloop config`: changes settings, then regenerates the installed files. */
import * as p from '@clack/prompts';
import { CHECK_NAME, PROFILE_MODELS, validate, type Config } from './config.js';
import { planFor, savedConfig, write } from './update.js';
import { ask, Cancelled, confirmWrite } from './wizard.js';

export async function configure(root: string, key?: string, value?: string): Promise<void> {
  const current = savedConfig(root);

  if (key !== undefined) {
    if (value === undefined) throw new Error(`Give a value: crewloop config ${key} <value>`);
    const config = set(current, key, value);
    validate(config);
    p.intro('crewloop config');
    return write(root, planFor(root, config));
  }

  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    throw new Error('No terminal to ask questions in. Use crewloop config <key> <value>.');
  }
  p.intro('crewloop config');
  try {
    const config = await ask(current);
    validate(config);
    await write(root, planFor(root, config), false, confirmWrite);
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error;
    p.cancel('Cancelled. Nothing was written.');
    process.exitCode = 1;
  }
}

/** Returns a copy with one dotted key changed. `validate` judges the value afterwards. */
export function set(current: Config, key: string, value: string): Config {
  const config = structuredClone(current);
  const [first, second, third, extra] = key.split('.');
  const number = /^\d+$/.test(value) ? Number(value) : value;

  if (key === 'workers' || key === 'passScore' || key === 'maxRetries' || key === 'tokenBudget') {
    Object.assign(config, { [key]: number });
  } else if (key === 'scout') {
    Object.assign(config, { scout: value === 'true' ? true : value === 'false' ? false : value });
  } else if (key === 'profile') {
    if (!Object.hasOwn(PROFILE_MODELS, value)) {
      throw new Error(`"profile" must be one of ${Object.keys(PROFILE_MODELS).join(', ')}.`);
    }
    const profile = value as Config['profile'];
    if (profile !== config.profile) config.models = structuredClone(PROFILE_MODELS[profile]);
    config.profile = profile;
  } else if (first === 'commands' && CHECK_NAME.test(second ?? '') && third === undefined) {
    const name = second!;
    const command = value.trim();
    // An empty built-in stays as '', or the detected command would come back.
    if (command || ['test', 'lint', 'typecheck'].includes(name)) config.commands[name] = command;
    else delete config.commands[name];
  } else if (
    first === 'models' &&
    Object.hasOwn(PROFILE_MODELS.balanced, second ?? '') &&
    (third === 'model' || third === 'effort') &&
    extra === undefined
  ) {
    Object.assign(config.models[second as keyof Config['models']], { [third]: value });
  } else {
    throw new Error(
      `Unknown setting "${key}". Use workers, scout, profile, passScore, maxRetries, tokenBudget, ` +
        'commands.<name> or models.<role>.<model|effort>.',
    );
  }
  return config;
}
