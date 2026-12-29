import { spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';
import { readVersion } from '../src/version.js';

// Runs the built file, as a user would. `npm test` builds first.
function run(...args: string[]) {
  return spawnSync(process.execPath, ['dist/bin.js', ...args], { encoding: 'utf8' });
}

test.each(['--version', '-v'])('%s prints the version', (flag) => {
  const result = run(flag);
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe(readVersion());
});

test.each([[['--help']], [[]]])('%j prints usage', (args) => {
  const result = run(...args);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('Usage: crewloop');
});

test.each(['--nope', 'nope'])('rejects %s', (input) => {
  const result = run(input);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('error:');
});
