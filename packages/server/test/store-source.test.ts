/** KC-110. Only the store knows about node:sqlite, and its modules say what they do. */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packages = fileURLToPath(new URL('../../', import.meta.url));
const store = ['server', 'src', 'store', ''].join(sep);

/** Source files below `packages`, by their path from there. Tests may import what they like. */
const sources = readdirSync(packages)
  .filter((name) => existsSync(`${packages}${name}${sep}src`))
  .flatMap((name) =>
    readdirSync(`${packages}${name}${sep}src`, { recursive: true, encoding: 'utf8' }).map((file) =>
      [name, 'src', file].join(sep),
    ),
  )
  .filter((file) => /\.[cm]?[jt]sx?$/.test(file) && !file.includes('.test.'));
const text = (file: string) => readFileSync(packages + file, 'utf8');

test('only packages/server/src/store imports node:sqlite', () => {
  assert.ok(sources.length > 20, 'the scan finds the packages');
  const users = sources.filter((file) => /['"`](?:node:)?sqlite['"`]/.test(text(file)));
  assert.ok(users.length > 0, 'the store uses it');
  assert.deepEqual(
    users.filter((file) => !file.startsWith(store)),
    [],
  );
});

test('every module of the store names its task and what it reads or writes', () => {
  const modules = sources.filter((file) => file.startsWith(store));
  assert.ok(modules.length >= 2);
  for (const file of modules) {
    const header = /^\/\*\*\n \* KC-\d{3}\. [\s\S]*?\*\//.exec(text(file))?.[0] ?? '';
    assert.match(header, /\b(?:reads?|writes?)\b/i, file);
  }
});
