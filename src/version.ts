import { readFileSync } from 'node:fs';

/** Read at runtime so the version has a single source: package.json. */
export function readVersion(): string {
  const manifest = new URL('../package.json', import.meta.url);
  return (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version;
}
