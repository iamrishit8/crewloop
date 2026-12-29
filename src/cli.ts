import { Command } from 'commander';
import { configure } from './configure.js';
import { doctor } from './doctor.js';
import { init, type InitOptions } from './init.js';
import { stats, type StatsOptions } from './stats.js';
import { uninstall, type UninstallOptions } from './uninstall.js';
import { update, type UpdateOptions } from './update.js';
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

  program
    .command('update')
    .description('reapply the saved config with the installed version')
    .option('--dry-run', 'show what would change, and write nothing')
    .option('--force', 'replace files you have edited, keeping a backup')
    .action((options: UpdateOptions) => update(process.cwd(), options));

  program
    .command('doctor')
    .description('check the setup for problems, without changing anything')
    .action(() => doctor(process.cwd()));

  program
    .command('stats')
    .description('show the tokens each run used, by agent and model')
    .option('-n, --last <runs>', 'how many recent runs to show', '5')
    .option('--all', 'show every run')
    .option('--json', 'print the figures as JSON')
    .action((options: StatsOptions) => stats(process.cwd(), options));

  program
    .command('config')
    .description('change the settings, by questions or one value at a time')
    .argument('[key]', 'such as workers, profile, commands.test or models.worker.model')
    .argument('[value]', 'the new value')
    .action((key?: string, value?: string) => configure(process.cwd(), key, value));

  program
    .command('uninstall')
    .description('remove what Crewloop added to the current project')
    .option('-y, --yes', 'remove without asking')
    .option('--dry-run', 'show what would be removed, and remove nothing')
    .option('--force', 'also remove files you have edited, keeping a backup')
    .action((options: UninstallOptions) => uninstall(process.cwd(), options));

  return program;
}
