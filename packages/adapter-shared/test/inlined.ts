/**
 * KC-225. Preloaded with `--import` to run the adapters' own tests against inlined code: each
 * module the tests import from an adapter is swapped for the same module built by `bundle.ts`.
 *
 * Purity: I/O. Writes the built modules to a temporary folder, removed when the process exits.
 * Reads: the hook sources.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildLibrary, REPO_ROOT } from '../src/bundle.ts';

/** Every adapter module that an adapter test imports. */
export const INLINED = [
  'packages/adapter-claude-code/src/hook.ts',
  'packages/adapter-claude-code/src/index.ts',
  'packages/adapter-codex/src/index.ts',
  'packages/adapter-codex/src/lookup.ts',
  'packages/adapter-shared/src/hook.ts',
];

const folder = mkdtempSync(join(tmpdir(), 'kc-inlined-'));
process.on('exit', () => rmSync(folder, { recursive: true, force: true }));
const swaps = new Map<string, string>();
INLINED.forEach((entry, index) => {
  const file = join(folder, `${index}.mjs`);
  writeFileSync(file, buildLibrary(entry));
  swaps.set(pathToFileURL(join(REPO_ROOT, entry)).href, pathToFileURL(file).href);
});

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    const swap = swaps.get(resolved.url);
    return swap === undefined ? resolved : { ...resolved, url: swap, format: 'module' };
  },
});
