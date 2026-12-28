/** KC-111. The tables for tokens, invites and keys, and files from before they existed. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { MIGRATIONS } from '../src/store/migrations.ts';
import {
  ANA,
  allEvents,
  at,
  connect,
  databaseRefuses,
  dump,
  insert,
  insertEvent,
  KIM,
  opened,
  type Row,
  row,
  SAM,
  SETTINGS,
  seal,
  storeError,
  tempFolder,
} from './helpers.ts';
import { call, invited, joined, newRoom, ok, secret, started } from './http-helpers.ts';

const COLUMNS = {
  tokens: ['hash', 'member_id', 'created_at', 'expires_at', 'revoked_at'],
  invites: ['hash', 'member_id', 'created_at', 'expires_at', 'used_at', 'revoked_at'],
  keys: ['name', 'value'],
};

/** Another value of the same kind and length. */
function otherHash(hash: Row[string] | undefined): Row[string] {
  if (hash instanceof Uint8Array) return Uint8Array.from(hash).reverse();
  assert.ok(typeof hash === 'string');
  const last = hash.endsWith('0') ? '1' : '0';
  return hash.slice(0, -1) + last;
}

test('the new tables have the columns of the specification', async (t) => {
  const db = (await newRoom(t)).raw();
  for (const [table, expected] of Object.entries(COLUMNS)) {
    const columns = db.prepare(`select name from pragma_table_xinfo('${table}')`).all();
    assert.deepEqual(columns.map(({ name }) => name).sort(), [...expected].sort(), table);
    const { strict } = db.prepare(`select strict from pragma_table_list('${table}')`).get() ?? {};
    assert.equal(strict, 1, `${table} is strict`);
  }
});

test('what a token and an invite say after each step', async (t) => {
  const room = await newRoom(t);
  const ana = await joined(room, 'ana');
  const kim = await invited(room, 'kim');
  const read = (table: string, id: string) => {
    const { hash: _hash, ...rest } = row(room.raw(), table, `member_id = '${id}'`);
    return rest;
  };
  const invite = { created_at: at(0), expires_at: at(72 * 3600), revoked_at: null };
  assert.deepEqual(read('invites', kim.id), { member_id: kim.id, ...invite, used_at: null });
  assert.deepEqual(read('invites', ana.id), { member_id: ana.id, ...invite, used_at: at(0) });
  const token = { member_id: ana.id, created_at: at(0), expires_at: null };
  assert.deepEqual(read('tokens', ana.id), { ...token, revoked_at: null });

  room.clock.now = new Date(at(9));
  const { token: owner } = room.owner;
  for (const { id } of [ana, kim]) {
    ok(await call(room, 'POST /v1/members/{id}/revoke', { token: owner, id, body: {} }));
  }
  assert.deepEqual(read('tokens', ana.id), { ...token, revoked_at: at(9) });
  assert.equal(read('invites', kim.id)['revoked_at'], at(9));
  assert.equal(read('tokens', room.owner.id)['revoked_at'], null);
});

test('the database refuses a token or invite for nobody, and one hash twice', async (t) => {
  const room = await newRoom(t);
  const db = room.raw();
  await invited(room, 'ana');
  for (const table of ['tokens', 'invites']) {
    const good = row(db, table);
    const hash = otherHash(good['hash']);
    databaseRefuses({ raw: db }, () => insert(db, table, good));
    for (const [name, value] of [
      ['member_id', 'm_nobody'],
      ['member_id', null],
      ['hash', null],
      // A token or code in clear.
      ['hash', secret(table === 'tokens' ? 'kc' : 'inv')],
      ['hash', 'Z'.repeat(64)],
      ['created_at', null],
      ...(table === 'invites' ? ([['expires_at', null]] as const) : []),
    ] as const) {
      const wrong = { ...good, hash, [name]: value };
      databaseRefuses({ raw: db }, () => insert(db, table, wrong));
    }
    // The same row is fine with a hash of its own.
    insert(db, table, { ...good, hash });
  }
  room.store().write((tx) => tx.addKey('member_salt', 'one'));
  databaseRefuses({ raw: db }, () => insert(db, 'keys', row(db, 'keys')));
  storeError(() => room.store().write((tx) => tx.addKey('member_salt', 'other')), 'invariant');
});

/** A file as the first version of the store left it, with something in every table. */
function firstVersion(file: string): DatabaseSync {
  const db = connect(file);
  db.exec('pragma journal_mode = wal');
  db.exec(MIGRATIONS[0]?.sql ?? '');
  db.exec('pragma user_version = 1');
  insert(db, 'room', { only_row: 1, id: 'r_1', settings: JSON.stringify(SETTINGS) });
  for (const { id, name, role, state, joinedAt } of [SAM, ANA, KIM]) {
    insert(db, 'members', { id, name, role, state, joined_at: joinedAt });
  }
  insert(db, 'sessions', { id: 's_3', client: 'codex', member_id: 'm_ana', ended: 0 });
  insert(db, 'subagents', { id: 'a_1', session_id: 's_3', parent_id: null });
  const first = seal();
  insertEvent(db, first);
  insertEvent(db, seal({ event_id: 'e_2' }, first.hash, at(1)));
  const holder = { holder: 'agent:codex:s_3', member_id: 'm_ana', reserved_for: null };
  const times = { granted_at: at(0), expires_at: at(3600) };
  insert(db, 'leases', { id: 'l_1', state: 'live', fence: 4, task_id: null, ...holder, ...times });
  const glob = { position: 0, glob: 'src/**', glob_key: 'src/**' };
  insert(db, 'lease_globs', { lease_id: 'l_1', state: 'live', ...glob });
  return db;
}

test('a file from before keeps everything and gets the new tables', async (t) => {
  assert.ok(MIGRATIONS.length >= 2, 'there is a second migration');
  const file = join(tempFolder(t), 'room.db');
  const old = firstVersion(file);
  const before = dump(old);
  for (const [table, rows] of Object.entries(before)) assert.ok(rows.length > 0, table);
  old.close();

  const store = opened(file);
  assert.deepEqual(
    allEvents(store).map(({ event_id }) => event_id),
    ['e_raw', 'e_2'],
  );
  assert.deepEqual(
    store.read((tx) => tx.members()),
    [
      { ...SAM, caps: { toolCallsPerDay: null, approvalsPerDay: null } },
      { ...ANA, caps: { toolCallsPerDay: null, approvalsPerDay: null } },
      KIM,
    ],
  );
  store.close();

  const now = connect(file);
  const after = dump(now);
  now.close();
  // Later migrations add tables, and columns at the end of a row.
  for (const [table, rows] of Object.entries(before)) {
    const kept = after[table]?.map((text, i) => text.startsWith(rows[i]?.slice(0, -1) ?? '?'));
    assert.deepEqual(
      kept,
      rows.map(() => true),
      table,
    );
  }
  assert.deepEqual([after['tokens'], after['invites']], [[], []]);
});

test('a server on such a file sees its room', async (t) => {
  const file = join(tempFolder(t), 'room.db');
  firstVersion(file).close();
  const server = await started({ file });
  t.after(() => server.close());
  assert.equal(server.setupCode, null);
  const answer = await call({ server, answers: [] }, 'GET /v1/health');
  assert.equal((ok(answer) as { roomReady: boolean }).roomReady, true);
});
