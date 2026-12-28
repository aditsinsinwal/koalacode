/** KC-110. Migrations are numbered, are never changed once shipped, and run once. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';

import { MIGRATIONS } from '../src/store/migrations.ts';
import { connect, dump, newRoom, opened, schema, tempFolder } from './helpers.ts';

/**
 * The SHA-256 of each migration's SQL, as hex. Add a line for a new migration: run this test and copy
 * the hash it reports. Never change a line that is on `main`, because files made with that migration
 * exist. Write a new migration instead.
 */
const SHIPPED: Record<number, string> = {
  1: 'a55cc3f97a2412102d3f7dcfe861bb34b465ffa4d520df8842873d7d5cd9a336',
  2: 'b80cb4054fa80429095ccb6ee715e97744121e33c4a1d2e23c301f92f0ee04b0',
  3: '490dc09f21759eb77eb35630e9e6e63a616367f241e4f64ff59baec8c35406ba',
  4: '2bb66a018065af65965fc7eedeb68a77adb362f5f12fc56828941db4ecc6f35b',
  5: 'cebb2882192b5a2066b25c360f9242b145e01c1d9de540fd122af12d717b606a',
  6: 'a854a707d5910d6d447085b9ca6892a8f47f3f7eaeb14b027b5601c885abfeba',
  7: 'cb67ea393ab6c952023703bd269d4402b35c2abf058a5d9270a40de529b39bac',
};

test('migrations are numbered from 1 without gaps', () => {
  assert.ok(MIGRATIONS.length > 0);
  assert.deepEqual(
    MIGRATIONS.map(({ number }) => number),
    MIGRATIONS.map((_, i) => i + 1),
  );
});

for (const [number, expected] of Object.entries(SHIPPED)) {
  test(`migration ${number} is never edited`, () => {
    const sql = MIGRATIONS[Number(number) - 1]?.sql ?? assert.fail('there is no such migration');
    assert.equal(createHash('sha256').update(sql, 'utf8').digest('hex'), expected);
  });
}

test('every migration has its hash here', () => {
  assert.equal(Object.keys(SHIPPED).length, MIGRATIONS.length);
});

test('user_version is the number of the last migration, and running them again changes nothing', (t) => {
  const { raw, open } = newRoom(t);
  const state = () => ({
    version: raw.prepare('pragma user_version').get()?.['user_version'],
    schema: schema(raw),
    rows: dump(raw),
  });
  const before = state();
  assert.equal(before.version, MIGRATIONS.length);
  open();
  open();
  assert.deepEqual(state(), before);
});

for (const { number } of MIGRATIONS) {
  test(`a file at version ${number} is brought up to date`, (t) => {
    const file = join(tempFolder(t), 'old.db');
    const old = connect(file);
    for (const migration of MIGRATIONS.slice(0, number)) old.exec(migration.sql);
    old.exec(`pragma user_version = ${number}`);
    old.close();
    opened(file).close();
    const now = connect(file);
    const fresh = newRoom(t, () => {});
    assert.deepEqual(schema(now), schema(fresh.raw));
    assert.deepEqual(dump(now), dump(fresh.raw));
    now.close();
  });
}
