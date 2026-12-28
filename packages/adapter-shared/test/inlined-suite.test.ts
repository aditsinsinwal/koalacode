/**
 * KC-225. Runs the adapters' tests a second time, the other way round from `npm test`: the modules
 * they import in-process are inlined by `bundle.ts`, and the plugin's processes run the TypeScript
 * entry. With `npm test`, every adapter test runs against both the sources and the generated code.
 *
 * Purity: I/O. Starts one test process, which uses loopback and temporary folders only.
 * Reads: the list of adapter test files.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from '../src/bundle.ts';

/** Not this file, and not those that already run both, or that test the build itself. */
const SKIP = ['inlined-suite.test.ts', 'bundle.test.ts', 'bin.test.ts'];

const files = ['adapter-claude-code', 'adapter-codex', 'adapter-shared'].flatMap((name) =>
  readdirSync(join(REPO_ROOT, 'packages', name, 'test'))
    .filter((file) => file.endsWith('.test.ts') && !SKIP.includes(file))
    .sort()
    .map((file) => `packages/${name}/test/${file}`),
);

test('every adapter test passes against inlined modules and the source entry', {
  timeout: 300_000,
}, async () => {
  assert.ok(files.includes('packages/adapter-claude-code/test/plugin.test.ts'));
  assert.ok(files.includes('packages/adapter-codex/test/hooks.test.ts'));
  const env: NodeJS.ProcessEnv = { ...process.env, KC_HOOK_FROM_SOURCE: '1' };
  delete env['NODE_TEST_CONTEXT'];
  const child = spawn(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      '--import',
      './scripts/test-setup/no-network.mjs',
      '--import',
      './packages/adapter-shared/test/inlined.ts',
      '--test',
      '--test-reporter=tap',
      ...files,
    ],
    { cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'ignore'] },
  );
  let tap = '';
  child.stdout.on('data', (chunk) => {
    tap += chunk;
  });
  const code = await new Promise((resolve) => child.on('close', resolve));
  const failed = [...tap.matchAll(/^ *not ok \d+ - (.*)$/gm)].map(([, name]) => name);
  assert.deepEqual(failed, []);
  assert.equal(code, 0);
  assert.match(tap, /^# pass [1-9]/m);
});
