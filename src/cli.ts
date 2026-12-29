import { Command } from 'commander';
import { init, type InitOptions } from './init.js';
import { readVersion } from './version.js';

export function createProgram(): Command {
  const program = new Command()
    .name('crewloop')
    .description('Install a token-efficient, self-checking agent workflow into your project.')
    .version(readVersion(), '-v, --version')
    .showHelpAfterError()
    .action(function (this: Command) {
      this.help();
    });

  program
    .command('init')
    .description('set up the workflow in the current project')
    .option('-y, --yes', 'accept the defaults without asking')
    .option('--dry-run', 'show what would change, and write nothing')
    .option('--force', 'replace files you have edited, keeping a backup')
    .action((options: InitOptions) => init(process.cwd(), options));

  return program;
}
