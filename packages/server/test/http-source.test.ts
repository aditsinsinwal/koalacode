/** KC-111. What the source of the server may use: node:http, node:crypto, core and its own modules. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('../src/', import.meta.url));
const modules = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts') && !file.startsWith(`store${sep}`))
  .map((file) => ({ file, text: readFileSync(join(src, file), 'utf8') }));

test('the server uses only node:http, node:crypto and core', () => {
  assert.ok(modules.some(({ file }) => file === 'server.ts'));
  assert.ok(modules.some(({ file }) => file === 'index.ts'));
  const allowed = /^(?:node:http|node:crypto|@koalacode\/core|\.{1,2}\/.+)$/;
  for (const { file, text } of modules) {
    // Types leave nothing behind when the code runs.
    const code = text.replace(/^(?:import|export) type [\s\S]*?;$/gm, '');
    for (const [, name = ''] of code.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      assert.match(name, allowed, file);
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
    assert.doesNotMatch(code, /\bconsole\b|\bprocess\.(?:stdout|stderr)\b/, file);
    assert.doesNotMatch(
      code,
      /\bfetch\(|\bhttp\.(?:request|get)\(|\{[^}]*\brequest\b[^}]*\} from/,
      file,
    );
  }
});

test('the setup code is compared in constant time', () => {
  assert.ok(modules.some(({ text }) => /\btimingSafeEqual\(/.test(text)));
});

test('every module says its task and what it reads or writes', () => {
  assert.ok(modules.length > 0);
  for (const { file, text } of modules) {
    const header = /^\/\*\*\n \* KC-\d{3}\. [\s\S]*?\*\//.exec(text)?.[0] ?? '';
    assert.match(header, /\b(?:reads?|writes?|re-exports?|pure)\b/i, file);
  }
});
