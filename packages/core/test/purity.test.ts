/** KC-101. Core has no I/O, clock or randomness, and every module says so (brief §12). */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

/** What a module may take from `node:crypto`. Nothing here is random. */
const CRYPTO: Record<string, string> = {
  'event-log.ts': '{ createHash }',
  'checkpoint.ts': '{ createPublicKey, verify }',
};

const src = new URL('../src/', import.meta.url);
const files = new Set(readdirSync(src).filter((name) => name.endsWith('.ts')));
for (const name of ['validate', 'redact', 'canonical', 'event-log']) files.add(`${name}.ts`);

for (const file of files) {
  test(`${file} is pure and says what it reads`, () => {
    const text = readFileSync(new URL(file, src), 'utf8');
    assert.match(text, /^\/\*\*\n \* KC-\d{3}\. [\s\S]*?\n \* Purity: [\s\S]*?\n \* Reads: /);
    for (const [, names, from = ''] of text.matchAll(
      /^(?:import|export)\s([^;'"]*?)\s*from\s+['"]([^'"]+)['"]/gm,
    )) {
      if (from === 'node:crypto') assert.equal(names?.trim(), CRYPTO[file]);
      else assert.match(from, /^\.\/[\w-]+\.ts$/);
    }
    assert.doesNotMatch(
      text,
      /^import\s*['"]|\bimport\(|\brequire\(|\bfetch\(|\bprocess\.|\bglobalThis\b|\bconsole\./m,
    );
    assert.doesNotMatch(text, /Date\.now|new Date\(\)|Math\.random|\bperformance\.|\bcrypto\./);
  });
}
