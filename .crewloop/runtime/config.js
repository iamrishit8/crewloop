/* eslint-disable */
/** The shape of .crewloop/config.json, its defaults and its validation. */
export const PROFILES = ['balanced', 'economy', 'quality'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const ROLES = ['scout', 'worker', 'finalRetry', 'tester', 'evaluator'];
export const PERMISSION_MODES = ['acceptEdits', 'dontAsk', 'auto'];
export const AUTO_DEFAULTS = {
    maxTasks: 10,
    maxSessionsPerTask: 3,
    sessionMinutes: 60,
    contextLimit: 0.35,
    usageLimit: 80,
    permissionMode: 'acceptEdits',
    allowedTools: [],
};
/** What .crewloop/.gitignore holds. */
export const IGNORED = 'runs/\nbackups/\nauto/\n';
export const CHECK_NAME = /^[a-zA-Z][\w-]*$/;
export const LIMITS = {
    workers: { min: 1, max: 5 },
    passScore: { min: 50, max: 100 },
    maxRetries: { min: 1, max: 5 },
};
const pick = (model, effort) => ({ model, effort });
export const PROFILE_MODELS = {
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
export function defaultConfig(commands) {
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
export class ConfigError extends Error {
}
/** Parses a saved config. Missing fields take defaults; unknown fields are kept. */
export function parseConfig(text, fallback) {
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        throw new ConfigError('.crewloop/config.json is not valid JSON. Fix or delete it, then rerun.');
    }
    if (!isObject(raw))
        throw new ConfigError('.crewloop/config.json must contain a JSON object.');
    const profile = raw.profile ?? fallback.profile;
    if (!PROFILES.includes(profile))
        fail('profile', `one of ${PROFILES.join(', ')}`);
    const config = {
        ...fallback,
        ...raw,
        profile,
        commands: { ...fallback.commands, ...asObject(raw.commands, 'commands') },
        models: { ...PROFILE_MODELS[profile], ...asObject(raw.models, 'models') },
    };
    validate(config);
    return config;
}
export function validate(config) {
    if (config.version !== 1)
        fail('version', '1. A newer Crewloop may have written this file');
    for (const key of ['workers', 'passScore', 'maxRetries']) {
        const { min, max } = LIMITS[key];
        const value = config[key];
        if (!Number.isInteger(value) || value < min || value > max) {
            fail(key, `a whole number from ${min} to ${max}`);
        }
    }
    if (!Number.isSafeInteger(config.tokenBudget) || config.tokenBudget < 0) {
        fail('tokenBudget', 'a whole number of tokens, or 0 for no budget');
    }
    if (typeof config.scout !== 'boolean')
        fail('scout', 'true or false');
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
        if (!EFFORTS.includes(choice.effort))
            fail(`models.${role}.effort`, `one of ${EFFORTS.join(', ')}`);
    }
    if (config.auto !== undefined)
        validateAuto(config.auto);
}
function validateAuto(auto) {
    if (!isObject(auto))
        fail('auto', 'an object');
    const settings = { ...AUTO_DEFAULTS, ...auto };
    const whole = (key, max) => {
        const value = settings[key];
        if (!Number.isInteger(value) || value < 1 || value > max)
            fail(`auto.${key}`, `a whole number from 1 to ${max}`);
    };
    const above = (key, max) => {
        const value = settings[key];
        if (typeof value !== 'number' || !(value > 0 && value <= max))
            fail(`auto.${key}`, `a number above 0, up to ${max}`);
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
    const tool = (entry) => typeof entry === 'string' && /^[A-Za-z][^\r\n]*$/.test(entry);
    if (!Array.isArray(settings.allowedTools) || !settings.allowedTools.every(tool)) {
        fail('auto.allowedTools', 'a list of tool rules, each starting with a letter');
    }
}
function fail(field, expected) {
    throw new ConfigError(`.crewloop/config.json: "${field}" must be ${expected}.`);
}
function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function asObject(value, field) {
    if (value === undefined)
        return {};
    if (!isObject(value))
        fail(field, 'an object');
    return value;
}
