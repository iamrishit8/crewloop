import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { readVersion } from '../src/version.js';

test('reports the version from package.json', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  expect(readVersion()).toBe(manifest.version);
});
