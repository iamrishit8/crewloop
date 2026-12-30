/** `crewloop doctor`: reports what is broken or out of date, and writes nothing. */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as p from '@clack/prompts';
import { ConfigError, defaultConfig, parseConfig, type Config } from './config.js';
import { artifacts } from './templates.js';
import { hasHook, MANIFEST, parseSettings, planChanges, readInside } from './writer.js';

export interface Findings {
  /** The workflow won't work until these are fixed. */
  problems: string[];
  warnings: string[];
  /** The user's own edits, which are not faults. */
  notes: string[];
}

export function doctor(root: string): void {
  const { problems, warnings, notes } = diagnose(root);
  p.intro('crewloop doctor');
  for (const line of problems) p.log.error(line);
  for (const line of warnings) p.log.warn(line);
  for (const line of notes) p.log.info(line);
  if (problems.length) process.exitCode = 1;
  p.outro(
    problems.length
      ? `${problems.length} problem(s) found.`
      : warnings.length
        ? 'The workflow is in place, with warnings.'
        : 'No problems found.',
  );
}

export function diagnose(root: string): Findings {
  const found: Findings = { problems: [], warnings: [], notes: [] };
  const { problems, warnings, notes } = found;
  const saved = readInside(root, '.crewloop/config.json');
  if (saved === undefined && readInside(root, MANIFEST) === undefined) {
    problems.push('Crewloop is not set up here. Run crewloop init.');
    return found;
  }

  const fallback = defaultConfig({ test: '', lint: '', typecheck: '' });
  let config: Config | undefined;
  if (saved === undefined) problems.push('.crewloop/config.json is missing. Run crewloop init.');
  else {
    try {
      config = parseConfig(saved, fallback);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      problems.push(error.message);
    }
  }

  const plugin = enabledPlugin(root);
  const ownHooks = Object.values(parseSettings(readInside(root, '.claude/settings.json'))?.hooks ?? {}).some(hasHook);
  // A project the plugin set up holds only a config, and has nothing else to check.
  if (plugin && !ownHooks && readInside(root, MANIFEST) === undefined) {
    notes.push(`Set up for the ${plugin} plugin, so there are no installed files to check.`);
    return found;
  }
  if (plugin) {
    warnings.push(
      `The ${plugin} plugin is enabled as well as this install. The plugin's hooks stay off here, but its skill and agents are a second copy. ` +
        `Turn it off for this project: add "enabledPlugins": { "${plugin}": false } to .claude/settings.local.json.`,
    );
  }

  const wanted = artifacts(config ?? fallback);
  for (const change of planChanges(root, wanted)) {
    const { path, action } = change;
    const artifact = wanted.find((a) => a.path === path);
    const kind = artifact?.kind;
    if (kind === 'config') continue;
    if (kind === 'hooks') {
      const settings = parseSettings(readInside(root, path));
      if (!settings) problems.push(`${path} is not valid JSON or its hooks are malformed. Fix it.`);
      else {
        const events = Object.keys(JSON.parse(artifact!.content) as object);
        const missing = events.filter((event) => !hasHook(settings.hooks?.[event]));
        if (missing.length) problems.push(`${path}: hooks missing for ${missing.join(', ')}. Run crewloop update.`);
        else if (action !== 'unchanged') warnings.push(`${path}: hooks are outdated. Run crewloop update.`);
      }
    } else if (kind === 'block') {
      const text = readInside(root, path);
      if (action === 'keep' && change.reason?.includes('broken')) {
        problems.push(`${path}: its crewloop markers are broken.`);
      } else if (!text?.includes('<!-- crewloop:start -->')) {
        problems.push(`${path}: the crewloop section is missing. Run crewloop update.`);
      } else if (action === 'keep') notes.push(`${path}: you edited the crewloop section.`);
      else if (action === 'update' && config) warnings.push(`${path}: outdated. Run crewloop update.`);
    } else if (action === 'create') {
      const optional = kind === 'seed' || path === '.crewloop/.gitignore';
      (optional ? warnings : problems).push(`${path} is missing. Run crewloop update.`);
    } else if (action === 'keep') notes.push(`${path}: ${change.reason}.`);
    // Without a readable config we can't tell what the file should say.
    else if (action === 'update' && config) warnings.push(`${path} is outdated. Run crewloop update.`);
    else if (action === 'remove' && config) warnings.push(`${path} is no longer used. Run crewloop update.`);
  }

  for (const tool of unignored(root)) {
    warnings.push(`${tool} is set up but doesn't ignore .crewloop/. Add that folder to its ignore list.`);
  }
  return found;
}

/** The Crewloop plugin's ID if Claude Code would load it here. Local settings override project, then user ones. */
function enabledPlugin(root: string): string | undefined {
  const user = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'settings.json');
  const read = [
    () => readFileSync(user, 'utf8'),
    () => readInside(root, '.claude/settings.json'),
    () => readInside(root, '.claude/settings.local.json'),
  ];
  const enabled: Record<string, unknown> = {};
  for (const file of read) {
    try {
      Object.assign(enabled, (JSON.parse(file() ?? '{}') as { enabledPlugins?: object }).enabledPlugins);
    } catch {
      // Missing or broken settings enable nothing.
    }
  }
  return Object.keys(enabled).find((id) => id.startsWith('crewloop@') && enabled[id] !== false);
}

const LINTERS = [
  {
    name: 'ESLint',
    key: 'eslintConfig',
    configs: ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts']
      .map((ext) => `eslint.config.${ext}`)
      .concat(['', '.js', '.cjs', '.json', '.yml', '.yaml'].map((ext) => `.eslintrc${ext}`)),
    ignores: ['.eslintignore'],
  },
  {
    name: 'Prettier',
    key: 'prettier',
    // Runs without a config file, so being installed is enough.
    dependency: 'prettier',
    configs: ['', '.json', '.yaml', '.yml', '.json5', '.js', '.mjs', '.cjs', '.toml']
      .map((ext) => `.prettierrc${ext}`)
      .concat(['js', 'mjs', 'cjs', 'ts'].map((ext) => `prettier.config.${ext}`)),
    // Prettier 3 skips what .gitignore lists, too.
    ignores: ['.prettierignore', '.gitignore'],
  },
  { name: 'Biome', key: undefined, dependency: '@biomejs/biome', configs: ['biome.json', 'biome.jsonc'], ignores: [] },
];

/** A text search, so an unusual way of ignoring the folder may still be reported. */
function unignored(root: string): string[] {
  let manifest: Record<string, unknown> = {};
  try {
    manifest = (JSON.parse(readInside(root, 'package.json') ?? '{}') as Record<string, unknown>) ?? {};
  } catch {
    // Not this command's concern.
  }
  const dependencies = { ...(manifest.dependencies as object), ...(manifest.devDependencies as object) };
  return LINTERS.filter(({ key, dependency, configs, ignores }) => {
    const present = configs.filter((file) => readInside(root, file) !== undefined);
    const listed = dependency !== undefined && dependency in dependencies;
    if (present.length === 0 && !listed && !(key && key in manifest)) return false;
    const texts = [...present, ...ignores].map((file) => readInside(root, file) ?? '');
    if (key) texts.push(JSON.stringify(manifest[key] ?? ''));
    // Ignoring only the run or backup folders leaves the scripts checked.
    return !texts.some((text) => /\.crewloop(?!\/(runs|backups))/.test(text));
  }).map((linter) => linter.name);
}
