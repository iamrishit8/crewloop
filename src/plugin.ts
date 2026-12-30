/**
 * The Claude Code plugin and its marketplace entry, generated from what `init` installs.
 * `npm run plugin` writes them; a test fails when the committed copy is out of date.
 */
import { PROFILE_MODELS } from './config.js';
import { agents, hooks, runtime, skill } from './templates.js';
import { readVersion } from './version.js';

const DESCRIPTION = 'Build, test and score code changes with a small agent crew.';
const OWNER = { name: 'Rishit Thakur' };

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

/** Every file, by its path from the repository root. */
export function pluginFiles(): Record<string, string> {
  const manifest = {
    name: 'crewloop',
    version: readVersion(),
    description: DESCRIPTION,
    author: OWNER,
    repository: 'https://github.com/iamrishit8/crewloop',
    license: 'MIT',
  };
  const marketplace = {
    name: 'crewloop',
    description: DESCRIPTION,
    owner: OWNER,
    plugins: [{ name: 'crewloop', source: './plugin', description: DESCRIPTION }],
  };
  const files: Record<string, string> = {
    '.claude-plugin/marketplace.json': json(marketplace),
    'plugin/.claude-plugin/plugin.json': json(manifest),
    'plugin/hooks/hooks.json': json({ hooks: hooks('${CLAUDE_PLUGIN_ROOT}/runtime/hook.js') }),
    'plugin/skills/crewloop/SKILL.md': skill(true),
  };
  for (const { name, content } of agents(PROFILE_MODELS.balanced, true)) files[`plugin/agents/${name}.md`] = content;
  for (const { name, content } of runtime()) files[`plugin/runtime/${name}`] = content;
  // The same bytes on every system.
  return Object.fromEntries(Object.entries(files).map(([path, content]) => [path, content.replace(/\r\n/g, '\n')]));
}
