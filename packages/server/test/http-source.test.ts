/** KC-111. KC-127. What the source of the server may use: node:http, node:crypto, core and its own modules. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { SetupCode } from '../src/access.ts';

const src = fileURLToPath(new URL('../src/', import.meta.url));
const modules = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts') && !file.startsWith(`store${sep}`))
  .map((file) => ({ file, text: readFileSync(join(src, file), 'utf8') }));

test('the server uses only node:http, node:crypto and core', () => {
  assert.ok(modules.some(({ file }) => file === 'server.ts'));
  assert.ok(modules.some(({ file }) => file === 'index.ts'));
  const allowed = /^(?:node:http|node:crypto|@koalacode\/core|\.{1,2}\/.+)$/;
  const also: Record<string, string[]> = {
    'address.ts': ['node:net'],
    'server.ts': ['node:https'],
    'start.ts': ['node:fs', 'node:net', 'node:path', 'node:util'],
  };
  for (const { file, text } of modules) {
    // Types leave nothing behind when the code runs.
    const code = text.replace(/^(?:import|export) type [\s\S]*?;$/gm, '');
    for (const [, name = ''] of code.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      if (!also[file]?.includes(name)) assert.match(name, allowed, file);
    }
  }
  const text = readFileSync(join(src, '..', 'package.json'), 'utf8');
  const { dependencies } = JSON.parse(text) as { dependencies: object };
  assert.deepEqual(Object.keys(dependencies), ['@koalacode/core']);
});

test('it never prints, and never calls anyone', () => {
  assert.ok(modules.length > 0);
  for (const { file, text } of modules) {
    const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    if (file !== 'main.ts')
      assert.doesNotMatch(code, /\bconsole\b|\bprocess\.(?:stdout|stderr)\b/, file);
    assert.doesNotMatch(
      code,
      /\bfetch\(|\bhttp\.(?:request|get)\(|\{[^}]*\brequest\b[^}]*\} from/,
      file,
    );
  }
});

test('the setup code is compared in constant time', (t) => {
  const compare = t.mock.method(crypto, 'timingSafeEqual');
  // Gives the replacement to modules that import the function by name.
  syncBuiltinESMExports();
  t.after(() => {
    compare.mock.restore();
    syncBuiltinESMExports();
  });
  const setup = new SetupCode();
  assert.equal(setup.matches('setup_wrong'), false);
  assert.equal(compare.mock.callCount(), 1);
  assert.equal(setup.matches(setup.code ?? ''), true);
  assert.equal(compare.mock.callCount(), 2);
});

test('every module says its task and what it reads or writes', () => {
  assert.ok(modules.length > 0);
  for (const { file, text } of modules) {
    const header = /^\/\*\*\n \* KC-\d{3}\. [\s\S]*?\*\//.exec(text)?.[0] ?? '';
    assert.match(header, /\b(?:reads?|writes?|re-exports?|pure)\b/i, file);
  }
});
