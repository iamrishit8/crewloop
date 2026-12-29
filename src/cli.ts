import { Command } from 'commander';
import { readVersion } from './version.js';

export function createProgram(): Command {
  return new Command()
    .name('crewloop')
    .description('Install a token-efficient, self-checking agent workflow into your project.')
    .version(readVersion(), '-v, --version')
    .showHelpAfterError()
    .action(function (this: Command) {
      this.help();
    });
}
