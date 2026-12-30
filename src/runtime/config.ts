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

export const PERMISSION_MODES = ['acceptEdits', 'dontAsk', 'auto'] as const;

/** Limits and permissions of `crewloop auto`. Every limit has a default and none can be turned off. */
export interface AutoSettings {
  maxTasks: number;
  maxSessionsPerTask: number;
  sessionMinutes: number;
  /** Share of the context window a session may fill before the task moves to a new one. */
  contextLimit: number;
  /** Percent of the usage limits at which to wait or stop. */
  usageLimit: number;
  permissionMode: (typeof PERMISSION_MODES)[number];
  /** Tools allowed on top of the defaults. */
  allowedTools: string[];
}

export const AUTO_DEFAULTS: AutoSettings = {
  maxTasks: 10,
  maxSessionsPerTask: 3,
  sessionMinutes: 60,
  contextLimit: 0.35,
  usageLimit: 80,
  permissionMode: 'acceptEdits',
  allowedTools: [],
};

export interface Config {
  version: 1;
  auto?: Partial<AutoSettings>;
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

/** What .crewloop/.gitignore holds. */
export const IGNORED = 'runs/\nbackups/\nauto/\n';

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
  if (config.auto !== undefined) validateAuto(config.auto);
}

function validateAuto(auto: unknown): void {
  if (!isObject(auto)) fail('auto', 'an object');
  const settings = { ...AUTO_DEFAULTS, ...auto } as AutoSettings;
  const whole = (key: 'maxTasks' | 'maxSessionsPerTask', max: number) => {
    const value = settings[key];
    if (!Number.isInteger(value) || value < 1 || value > max) fail(`auto.${key}`, `a whole number from 1 to ${max}`);
  };
  const above = (key: 'sessionMinutes' | 'contextLimit' | 'usageLimit', max: number) => {
    const value = settings[key];
    if (typeof value !== 'number' || !(value > 0 && value <= max)) fail(`auto.${key}`, `a number above 0, up to ${max}`);
  };
  whole('maxTasks', 100);
  whole('maxSessionsPerTask', 10);
  above('sessionMinutes', 1440);
  above('contextLimit', 0.9);
  above('usageLimit', 100);
  if (!PERMISSION_MODES.includes(settings.permissionMode)) {
    fail('auto.permissionMode', `one of ${PERMISSION_MODES.join(', ')}`);
  }
  // Each becomes its own argument, so none may look like an option.
  const tool = (entry: unknown) => typeof entry === 'string' && /^[A-Za-z][^\r\n]*$/.test(entry);
  if (!Array.isArray(settings.allowedTools) || !settings.allowedTools.every(tool)) {
    fail('auto.allowedTools', 'a list of tool rules, each starting with a letter');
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
