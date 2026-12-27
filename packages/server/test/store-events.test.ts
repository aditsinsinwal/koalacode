/** KC-110. The event log: what the store appends, and what the database refuses from anyone. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { type RoomEvent, verifyChain } from '@koalacode/core';

import { eventFits } from '../src/store/migrations.ts';
import type { WriteTx } from '../src/store/store.ts';
import {
  allEvents,
  at,
  connect,
  databaseRefuses,
  dump,
  event,
  insertEvent,
  type NewEvent,
  newRoom,
  type Room,
  refuses,
  roomToken,
  row,
  seal,
  storeError,
} from './helpers.ts';

/** Appends events a second apart, from e_1 on. */
function log({ store, clock }: Room, length: number): RoomEvent[] {
  return Array.from({ length }, (_, i) => {
    clock.now = new Date(at(i));
    return store.write((tx) => tx.append(event(`e_${i + 1}`)));
  });
}
const lastHash = ({ store }: Room) => store.read((tx) => tx.lastHash());

// Through the store.

test('append seals an event, and events() gives back exactly what it returned', (t) => {
  const room = newRoom(t);
  assert.equal(lastHash(room), null);
  assert.deepEqual(allEvents(room.store), []);

  const written = log(room, 3);
  const expected: RoomEvent[] = [];
  for (const i of [0, 1, 2]) {
    expected.push(seal(event(`e_${i + 1}`), expected[i - 1]?.hash ?? null, at(i)));
  }
  assert.deepEqual(written, expected);
  assert.deepEqual(allEvents(room.store), written);
  assert.equal(lastHash(room), written[2]?.hash);
  assert.deepEqual(verifyChain(allEvents(room.store), null), {
    ok: true,
    value: { events: 3, lastHash: written[2]?.hash },
  });
});

test('append sets the time itself, also when the caller sends one', (t) => {
  const { store } = newRoom(t);
  const sent: NewEvent & { ts: string } = { ...event('e_1'), ts: at(-500) };
  assert.equal(store.write((tx) => tx.append(sent)).ts, at(0));
});

test('several events in one transaction follow each other', (t) => {
  const { store } = newRoom(t);
  const written = store.write((tx) => {
    const both = [tx.append(event('e_1')), tx.append(event('e_2'))];
    assert.deepEqual(tx.events({ after: null, limit: 10 }), both);
    assert.equal(tx.lastHash(), both[1]?.hash);
    return both;
  });
  assert.equal(written[1]?.prev_hash, written[0]?.hash);
  assert.deepEqual(allEvents(store), written);
});

test('a secret is removed before the event is stored, and is nowhere in the files', (t) => {
  const { store, folder } = newRoom(t);
  const { data } = event('e_1');
  const stored = store.write((tx) =>
    tx.append(event('e_1', { data: { ...data, globs: [`docs/${roomToken}`] } })),
  );
  assert.deepEqual(stored.data, { ...data, globs: ['docs/[redacted]'] });
  assert.deepEqual(allEvents(store), [stored]);
  assert.equal(verifyChain(allEvents(store), null).ok, true);
  for (const name of readdirSync(folder)) {
    assert.ok(!readFileSync(join(folder, name)).includes(roomToken), name);
  }
});

test('events are read in pages, oldest first', (t) => {
  const room = newRoom(t);
  assert.equal(
    room.store.read((tx) => tx.events({ after: 'e_1', limit: 10 })),
    null,
  );
  log(room, 5);
  const pages: [after: string | null, limit: number, ids: string[] | null][] = [
    [null, 2, ['e_1', 'e_2']],
    ['e_2', 2, ['e_3', 'e_4']],
    ['e_4', 2, ['e_5']],
    ['e_5', 2, []],
    [null, 5, ['e_1', 'e_2', 'e_3', 'e_4', 'e_5']],
    ['e_1', 100, ['e_2', 'e_3', 'e_4', 'e_5']],
    ['e_9', 2, null],
    ['', 2, null],
  ];
  for (const [after, limit, ids] of pages) {
    const page = room.store.read((tx) => tx.events({ after, limit }));
    assert.deepEqual(page?.map(({ event_id }) => event_id) ?? null, ids, `${after}, ${limit}`);
  }
});

const BAD_FIELDS: [name: string, over: object][] = [
  ['an event id that exists', { event_id: 'e_1' }],
  ['an unknown channel', { channel: 'secret' }],
  ['no channel', { channel: null }],
  ['an unknown client', { client: 'browser' }],
  ['no client', { client: null }],
  ['an unknown person', { on_behalf_of: 'human:m_zoe' }],
  // `agent:` is as long as `human:`, so cutting off six characters is not enough.
  ['an agent as the person', { on_behalf_of: 'agent:m_ana' }],
  ['nobody as the person', { on_behalf_of: null }],
];

for (const [name, over] of BAD_FIELDS) {
  test(`an event with ${name} is refused by the store and by the database`, (t) => {
    const room = newRoom(t);
    log(room, 2);
    refuses(room, (tx) => tx.append(event('e_3', over)), 'invariant');
    databaseRefuses(room, (db) => insertEvent(db, seal(over, lastHash(room), at(5))));
  });
}

test('an event that cannot be sealed is refused', (t) => {
  const room = newRoom(t);
  const data = { ...event('e_1').data, fence: Number.NaN };
  refuses(room, (tx) => tx.append(event('e_1', { data })));
});

// Past the store.

test('the database takes an event that follows the last one, and the store sees it', (t) => {
  const room = newRoom(t);
  const first = seal({}, null);
  insertEvent(room.raw, first);
  // The same moment is not before the last event.
  const second = seal({ event_id: 'e_raw2' }, first.hash);
  insertEvent(room.raw, second);
  const third = room.store.write((tx) => tx.append(event('e_1')));
  assert.equal(third.prev_hash, second.hash);
  assert.deepEqual(allEvents(room.store), [first, second, third]);
});

const next = (room: Room, over: object = {}) => seal(over, lastHash(room), at(5));
const FORGED: [name: string, body: (room: Room, written: RoomEvent[]) => RoomEvent | string][] = [
  ['starts a new chain', () => seal({}, null, at(5))],
  ['follows an older event', (_, [first]) => seal({}, first?.hash ?? null, at(5))],
  ['was changed after it was sealed', (room) => ({ ...next(room), client: 'cli' })],
  ['has the hash of another event', (room, [first]) => ({ ...next(room), hash: `${first?.hash}` })],
  ['has no hash', (room) => JSON.stringify({ ...next(room), hash: undefined })],
  ['is older than the last one', (room) => seal({}, lastHash(room), at(0))],
  ['is not JSON', () => 'x'],
  ['is empty', () => ''],
  ['is not an object', () => 'null'],
  [
    // SQLite reads the first of two equal keys and JSON.parse the last, so the column would differ
    // from what was hashed.
    'names its channel twice',
    (room) => `{"channel":"private",${JSON.stringify(next(room)).slice(1)}`,
  ],
];
for (const [name, body] of FORGED) {
  test(`the database refuses an event that ${name}`, (t) => {
    const room = newRoom(t);
    const written = log(room, 2);
    databaseRefuses(room, (db) => insertEvent(db, body(room, written)), /malformed JSON/);
  });
}

test('a first event that claims to follow another is refused', (t) => {
  databaseRefuses(newRoom(t), (db) => insertEvent(db, seal({}, `sha256:${'a'.repeat(64)}`)));
});

/** Each row is right in every other way: it follows the last event and has the right hash. */
const REWRITES: [name: string, sql: string, body: (room: Room) => object | null][] = [
  ['UPDATE', "update events set body = '{}'", () => null],
  ['UPDATE without a change', 'update events set body = body', () => null],
  ['UPDATE OR REPLACE', 'update or replace events set rowid = 1 where rowid = 2', () => null],
  ['DELETE of everything', 'delete from events', () => null],
  ['DELETE of the last event', "delete from events where event_id = 'e_2'", () => null],
  [
    'INSERT OR REPLACE by event_id',
    'insert or replace into events (body) values (?)',
    (room) => next(room, { event_id: 'e_1' }),
  ],
  [
    'INSERT OR REPLACE by seq',
    'insert or replace into events (rowid, body) values (1, ?)',
    (room) => next(room),
  ],
  [
    'UPSERT that updates',
    `insert into events (body) values (?)
     on conflict (event_id) do update set body = excluded.body`,
    (room) => next(room, { event_id: 'e_1' }),
  ],
  [
    'UPSERT that does nothing',
    'insert into events (body) values (?) on conflict (event_id) do nothing',
    (room) => next(room, { event_id: 'e_1' }),
  ],
];
for (const [name, sql, body] of REWRITES) {
  test(`the database refuses ${name} on events`, (t) => {
    const room = newRoom(t);
    log(room, 2);
    const event = body(room);
    databaseRefuses(room, (db) =>
      db.prepare(sql).run(...(event === null ? [] : [JSON.stringify(event)])),
    );
  });
}

for (const seq of [0, -5]) {
  test(`an event can't be put before the others with row number ${seq}`, (t) => {
    const room = newRoom(t);
    const expected = log(room, 2);
    const third = next(room);
    try {
      room.raw
        .prepare('insert into events (rowid, body) values (?, ?)')
        .run(seq, JSON.stringify(third));
      expected.push(third);
    } catch {
      // Refusing it is right, and so is storing it as the last one.
    }
    assert.deepEqual(allEvents(room.store), expected);
  });
}

test('a connection without event_fits cannot add events', (t) => {
  const room = newRoom(t);
  const plain = new (room.raw.constructor as new (file: string) => typeof room.raw)(room.file);
  const before = dump(room.raw);
  try {
    assert.throws(() => insertEvent(plain, next(room)));
  } finally {
    plain.close();
  }
  assert.deepEqual(dump(room.raw), before);
});

test('the columns of an event come from its text and cannot be set', (t) => {
  const room = newRoom(t);
  const [written] = log(room, 1);
  const { event_id, prev_hash, hash } = row(room.raw, 'events');
  assert.deepEqual([event_id, prev_hash, hash], [written?.event_id, null, written?.hash]);
  const columns = room.raw.prepare("select name, hidden from pragma_table_xinfo('events')").all();
  // 2 and 3 are the two kinds of generated column.
  const generated = columns.filter(({ hidden }) => hidden === 2 || hidden === 3);
  const names = generated.map(({ name }) => String(name));
  for (const name of ['event_id', 'channel', 'ts', 'prev_hash', 'hash']) {
    assert.ok(names.includes(name), name);
  }
  assert.throws(() =>
    room.raw
      .prepare('insert into events (body, event_id) values (?, ?)')
      .run(JSON.stringify(next(room)), 'e_other'),
  );
});

test('event_fits answers 1 or 0 and never throws', () => {
  const first = seal();
  const rows: [body: string, prev: string | null, fits: 0 | 1][] = [
    [JSON.stringify(first), null, 1],
    [JSON.stringify(first), first.hash, 0],
    [JSON.stringify(seal({}, first.hash)), first.hash, 1],
    [JSON.stringify(seal({}, first.hash)), null, 0],
    [JSON.stringify({ ...first, model: 'other' }), null, 0],
    ['', null, 0],
    ['{', null, 0],
    ['null', null, 0],
    ['[]', null, 0],
    ['7', null, 0],
  ];
  for (const [body, prev, fits] of rows) assert.equal(eventFits(body, prev), fits, body);
});

// The row about the end of the log.

const HEAD: [name: string, sql: string][] = [
  ['a lower fence', 'update head set last_fence = last_fence - 1'],
  ['a lower event count', 'update head set events = events - 1'],
  ['an earlier time', `update head set last_ts = '${at(-1)}'`],
  ['no time', 'update head set last_ts = null'],
  ['no row', 'delete from head'],
];
for (const [name, sql] of HEAD) {
  test(`head can't get ${name}`, (t) => {
    const room = newRoom(t);
    log(room, 2);
    // Any fence will do.
    room.raw.exec('update head set last_fence = last_fence + 3');
    databaseRefuses(room, (db) => db.exec(sql));
  });
}

test("head can't get a second row, or be replaced by a fresh one", (t) => {
  const fresh = newRoom(t, () => {});
  const start = row(fresh.raw, 'head');
  const room = newRoom(t);
  log(room, 2);
  room.raw.exec('update head set last_fence = last_fence + 3');
  databaseRefuses(room, (db) =>
    db.exec(
      `insert into head select ${Object.keys(start).map((key, i) => (i ? key : 2))} from head`,
    ),
  );
  const columns = Object.keys(start);
  const values = columns.map((name) => start[name] ?? null);
  databaseRefuses(room, (db) =>
    db
      .prepare(`insert or replace into head (${columns}) values (${columns.map(() => '?')})`)
      .run(...values),
  );
});

test('a refused event leaves the next one free to follow', (t) => {
  const room = newRoom(t);
  const [first] = log(room, 1);
  const append = (tx: WriteTx) => tx.append(event('e_1'));
  storeError(() => room.store.write(append), 'invariant');
  const other = connect(room.file);
  assert.throws(() => insertEvent(other, 'x'));
  other.close();
  const second = room.store.write((tx) => tx.append(event('e_2')));
  assert.equal(second.prev_hash, first?.hash);
});
