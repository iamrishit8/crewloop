/** What a session needs before it starts: an installed Crewloop, its settings and its permissions. */
import { AUTO_DEFAULTS, defaultConfig, parseConfig, type AutoSettings, type Config } from '../config.js';
import { hasHook, parseSettings, readInside } from '../writer.js';

export interface Setup {
  config: Config;
  auto: AutoSettings;
}

/** Read once, so a session that edits the config can't raise its own limits. */
export function setup(root: string): Setup {
  const saved = readInside(root, '.crewloop/config.json');
  const hooks = parseSettings(readInside(root, '.claude/settings.json'))?.hooks ?? {};
  const installed =
    saved !== undefined &&
    readInside(root, '.crewloop/runtime/cli.js') !== undefined &&
    readInside(root, '.claude/skills/crewloop/SKILL.md') !== undefined &&
    Object.values(hooks).some(hasHook);
  if (!installed) throw new Error('Crewloop is not fully set up here. Run crewloop init, or crewloop doctor to see why.');
  const config = parseConfig(saved, defaultConfig({ test: '', lint: '', typecheck: '' }));
  return { config, auto: { ...AUTO_DEFAULTS, ...config.auto } };
}

/**
 * Claude Code matches each part of a joined command on its own, so each part needs its own rule.
 * A `*` in a rule matches any text, so a part holding one gets none.
 */
function checkRules(config: Config): { allowed: string[]; unruled: string[] } {
  const parts = Object.values(config.commands).flatMap((command) =>
    // A `&&` inside quotes doesn't join commands.
    (command.match(/(?:"[^"]*"|'[^']*'|(?<!&)&(?!&)|[^&])+/g) ?? []).map((part) => part.trim()).filter(Boolean),
  );
  return { allowed: parts.filter((p) => !p.includes('*')), unruled: parts.filter((p) => p.includes('*')) };
}

export const unruledChecks = ({ config }: Setup) => checkRules(config).unruled;

export function allowedTools({ config, auto }: Setup): string[] {
  return [
    ...new Set([
      'Read',
      'Grep',
      'Glob',
      'Edit',
      'Write',
      'Agent',
      'Skill',
      'Bash(node .crewloop/runtime/cli.js *)',
      ...checkRules(config).allowed.map((command) => `Bash(${command})`),
      ...auto.allowedTools,
    ]),
  ];
}
