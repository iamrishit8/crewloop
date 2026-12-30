/** The shape of .crewloop/config.json, its defaults and its validation. */

export const PROFILES = ['balanced', 'economy', 'quality'] as const;
export type Profile = (typeof PROFILES)[number];

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

const ROLES = ['scout', 'worker', 'finalRetry', 'tester', 'evaluator'] as const;
export type Role = (typeof ROLES)[number];

export interface ModelChoice {
  model: string;
  effort: Effort;
}

export interface Commands {
  test: string;
  lint: string;
  typecheck: string;
  /** Custom checks, which the gate runs after the three above. */
  [name: string]: string;
}

export interface Config {
  version: 1;
  workers: number;
  scout: boolean;
  profile: Profile;
  passScore: number;
  maxRetries: number;
  /** Tokens a run may use before it pauses to ask. 0 is off. */
  tokenBudget: number;
  commands: Commands;
  models: Record<Role, ModelChoice>;
}

export const CHECK_NAME = /^[a-zA-Z][\w-]*$/;

export const LIMITS = {
  workers: { min: 1, max: 5 },
  passScore: { min: 50, max: 100 },
  maxRetries: { min: 1, max: 5 },
} as const;

const pick = (model: string, effort: Effort): ModelChoice => ({ model, effort });

export const PROFILE_MODELS: Record<Profile, Record<Role, ModelChoice>> = {
  balanced: {
    scout: pick('haiku', 'low'),
    worker: pick('sonnet', 'medium'),
    finalRetry: pick('opus', 'high'),
    tester: pick('sonnet', 'low'),
    evaluator: pick('opus', 'medium'),
  },
  economy: {
    scout: pick('haiku', 'low'),
    worker: pick('sonnet', 'medium'),
    finalRetry: pick('opus', 'medium'),
    tester: pick('haiku', 'low'),
    evaluator: pick('sonnet', 'medium'),
  },
  quality: {
    scout: pick('haiku', 'low'),
    worker: pick('opus', 'medium'),
    finalRetry: pick('opus', 'high'),
    tester: pick('sonnet', 'medium'),
    evaluator: pick('opus', 'high'),
  },
};

export function defaultConfig(commands: Commands): Config {
  return {
    version: 1,
    workers: 3,
    scout: false,
    profile: 'balanced',
    passScore: 80,
    maxRetries: 3,
    tokenBudget: 0,
    commands,
    models: structuredClone(PROFILE_MODELS.balanced),
  };
}

export class ConfigError extends Error {}

/** Parses a saved config. Missing fields take defaults; unknown fields are kept. */
export function parseConfig(text: string, fallback: Config): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError('.crewloop/config.json is not valid JSON. Fix or delete it, then rerun.');
  }
  if (!isObject(raw)) throw new ConfigError('.crewloop/config.json must contain a JSON object.');

  const profile = raw.profile ?? fallback.profile;
  if (!PROFILES.includes(profile as Profile)) fail('profile', `one of ${PROFILES.join(', ')}`);

  const config = {
    ...fallback,
    ...raw,
    profile,
    commands: { ...fallback.commands, ...asObject(raw.commands, 'commands') },
    models: { ...PROFILE_MODELS[profile as Profile], ...asObject(raw.models, 'models') },
  } as Config;
  validate(config);
  return config;
}

export function validate(config: Config): void {
  if (config.version !== 1) fail('version', '1. A newer Crewloop may have written this file');
  for (const key of ['workers', 'passScore', 'maxRetries'] as const) {
    const { min, max } = LIMITS[key];
    const value = config[key];
    if (!Number.isInteger(value) || value < min || value > max) {
      fail(key, `a whole number from ${min} to ${max}`);
    }
  }
  if (!Number.isSafeInteger(config.tokenBudget) || config.tokenBudget < 0) {
    fail('tokenBudget', 'a whole number of tokens, or 0 for no budget');
  }
  if (typeof config.scout !== 'boolean') fail('scout', 'true or false');
  for (const [name, command] of Object.entries(config.commands)) {
    if (!CHECK_NAME.test(name)) {
      fail(`commands.${name}`, 'renamed: check names start with a letter and use only letters, digits, _ and -');
    }
    if (typeof command !== 'string' || /[\r\n]/.test(command)) {
      fail(`commands.${name}`, 'a single line of text');
    }
  }
  // Model names are written into agent frontmatter, so keep them to safe characters.
  for (const role of ROLES) {
    const choice = config.models[role];
    if (!isObject(choice) || typeof choice.model !== 'string' || !/^[\w.:[\]-]+$/.test(choice.model)) {
      fail(`models.${role}.model`, 'a model alias or ID');
    }
    if (!EFFORTS.includes(choice.effort)) fail(`models.${role}.effort`, `one of ${EFFORTS.join(', ')}`);
  }
}

function fail(field: string, expected: string): never {
  throw new ConfigError(`.crewloop/config.json: "${field}" must be ${expected}.`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asObject(value: unknown, field: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (!isObject(value)) fail(field, 'an object');
  return value;
}
