/** Writes plugin/ and the marketplace file. Run `npm run plugin`. */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluginFiles } from '../dist/plugin.js';

const root = new URL('../', import.meta.url);
// Wholly generated, so files no longer made don't linger.
rmSync(new URL('plugin/', root), { recursive: true, force: true });
for (const [path, content] of Object.entries(pluginFiles())) {
  const file = new URL(path, root);
  mkdirSync(dirname(fileURLToPath(file)), { recursive: true });
  writeFileSync(file, content);
}
