#!/usr/bin/env node
/**
 * KC-225. `npm run build:hooks -w @koalacode/adapter-shared`: writes the generated hook files.
 * With `--check` it writes nothing and fails when one does not match a fresh build.
 *
 * Purity: I/O. Reads the hook sources, writes only the files in `HOOK_BUNDLES`.
 */
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILD_COMMAND, buildHook, HOOK_BUNDLES, REPO_ROOT, staleHooks } from './bundle.ts';

if (process.argv.includes('--check')) {
  const stale = staleHooks();
  for (const output of stale) console.error(`stale: ${output}. Run ${BUILD_COMMAND}.`);
  process.exitCode = stale.length > 0 ? 1 : 0;
} else {
  for (const { entry, output } of HOOK_BUNDLES) {
    const path = join(REPO_ROOT, output);
    writeFileSync(path, buildHook(entry));
    chmodSync(path, 0o755);
    console.log(`wrote ${output}`);
  }
}
