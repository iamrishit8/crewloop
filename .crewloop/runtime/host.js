/* eslint-disable */
/** Whether this runtime is the Claude Code plugin's or a project's own copy, and what differs between them. */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultConfig, IGNORED } from './config.js';
import { detect } from './detect.js';
const here = dirname(fileURLToPath(import.meta.url));
export const PLUGIN = existsSync(join(here, '..', '.claude-plugin', 'plugin.json'));
/** How to run the commands of this runtime. */
export const CLI = PLUGIN ? `node "${join(here, 'cli.js').replaceAll('\\', '/')}"` : 'node .crewloop/runtime/cli.js';
/** A plugin's agents are started by a name that carries the plugin's. */
export const agentName = (role) => `${PLUGIN ? 'crewloop:' : ''}crewloop-${role}`;
/** The name without the plugin's, so both installs' agents are treated alike. */
export const bare = (agent) => agent.replace(/^crewloop:(?=crewloop-)/, '');
/** The project a plugin command is for. Its shell isn't told, and may be in a subfolder. */
export function projectRoot(from) {
    if (process.env.CLAUDE_PROJECT_DIR)
        return process.env.CLAUDE_PROJECT_DIR;
    for (let at = from;; at = dirname(at)) {
        if (existsSync(join(at, '.crewloop', 'config.json')))
            return at;
        // Never a project above this repository.
        if (existsSync(join(at, '.git')) || at === homedir() || dirname(at) === at)
            return from;
    }
}
function repositoryTop(from) {
    for (let at = from;; at = dirname(at)) {
        if (existsSync(join(at, '.git')))
            return at;
        if (at === homedir() || dirname(at) === at)
            return undefined;
    }
}
/** Whether `crewloop init` set up hooks here, which then act instead of the plugin's. */
export function hasOwnHooks(root) {
    if (!existsSync(join(root, '.crewloop', 'runtime', 'hook.js')))
        return false;
    return ['settings.json', 'settings.local.json'].some((file) => {
        try {
            const { hooks } = JSON.parse(readFileSync(join(root, '.claude', file), 'utf8'));
            return JSON.stringify(hooks ?? {}).includes('.crewloop/runtime/hook.js');
        }
        catch {
            return false;
        }
    });
}
/** Gives a project that has no config the default one, overwriting nothing. Returns what it wrote. */
export function setUp(root) {
    if (existsSync(join(root, '.crewloop', 'config.json')))
        return;
    if (existsSync(homedir()) && realpathSync(root) === realpathSync(homedir()))
        throw new Error('This is your home folder. Start Claude Code inside a project.');
    // Hooks look where Claude Code was started, usually the top: a config further down would go unseen.
    const top = repositoryTop(root);
    if (top && top !== root) {
        throw new Error(`Nothing is set up here yet. Run this from ${top}, or if Claude Code was started in ${root}, run \`npx crewloop init\` there.`);
    }
    const folder = join(root, '.crewloop');
    if (existsSync(folder)) {
        const inside = relative(realpathSync(root), realpathSync(folder));
        if (inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) {
            throw new Error('.crewloop points outside the project, so Crewloop won\'t write to it.');
        }
    }
    const config = defaultConfig(detect(root).commands);
    const files = { '.gitignore': IGNORED, 'config.json': JSON.stringify(config, null, 2) + '\n' };
    mkdirSync(join(root, '.crewloop'), { recursive: true });
    const written = Object.entries(files).flatMap(([name, content]) => {
        try {
            writeFileSync(join(root, '.crewloop', name), content, { flag: 'wx' });
            return [`.crewloop/${name}`];
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
            return [];
        }
    });
    const checks = Object.entries(config.commands).flatMap(([name, command]) => (command ? [`${name} "${command}"`] : []));
    return `Created ${written.join(' and ')}. Checks: ${checks.join(', ') || 'none found, so add them to config.json'}.`;
}
