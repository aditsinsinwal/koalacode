/** KC-110. KC-127. Opening a store: new files, files that are there already, and files that can't be used. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';

import { type OpenFailure, openStore } from '../src/store/store.ts';
import {
  at,
  connect,
  contents,
  dump,
  event,
  lease,
  newRoom,
  opened,
  row,
  schema,
  tempFolder,
} from './helpers.ts';

const open = (file: string) => openStore({ file, clock: () => new Date(at(0)) });
const fails = (file: string, code: OpenFailure['code']) =>
  assert.deepEqual(open(file), { ok: false, code });

/** A file with a room, two events and a lease, that nothing has open. */
function closedRoom(t: TestContext): string {
  const { store, raw, file } = newRoom(t);
  store.write((tx) => tx.append(event('e_1')));
  store.write((tx) => tx.append(event('e_2')));
  store.write((tx) =>
    tx.applyLeases({ changed: [lease('l_1', 3, ['src/**', 'a'])], ended: [], lastFence: 3 }),
  );
  raw.close();
  store.close();
  return file;
}

test('a file has the same contents when it is opened again', (t) => {
  const room = newRoom(t);
  room.store.write((tx) => {
    tx.append(event('e_1'));
    tx.append(event('e_2', { channel: 'private' }));
    tx.endSession('s_1');
    tx.applyLeases({ changed: [lease('l_1', 3, ['src/**', 'a'])], ended: [], lastFence: 3 });
  });
  const before = contents(room.store);
  assert.deepEqual(contents(room.open()), before, 'while it is open');
  room.store.close();
  assert.deepEqual(contents(room.open()), before, 'after it was closed');
});

test('opening an up-to-date file changes nothing, also during a write', (t) => {
  const file = closedRoom(t);
  const before = readFileSync(file);
  for (let times = 0; times < 2; times += 1) opened(file).close();
  assert.ok(readFileSync(file).equals(before));

  const { store, open: again, raw } = newRoom(t);
  const [was, tables] = [dump(raw), schema(raw)];
  store.write(() => again());
  assert.deepEqual([dump(raw), schema(raw)], [was, tables]);
});

test('only the user can read and write the files', { skip: process.platform === 'win32' }, (t) => {
  const file = join(tempFolder(t), 'room.db');
  // With this mask, a file made without a mode can be read and written by everyone.
  const mask = process.umask(0);
  try {
    const store = opened(file);
    store.write((tx) => tx.createRoom({ id: 'r_1', settings: {} as never }));
    for (const end of ['', '-wal', '-shm']) {
      assert.equal((statSync(file + end).mode & 0o777).toString(8), '600', `room.db${end}`);
    }
    store.close();
  } finally {
    process.umask(mask);
  }
});

test('the connection is set up to be durable and to wait', (t) => {
  const file = join(tempFolder(t), 'room.db');
  // These settings belong to a connection, so they can only be asked on the store's own.
  const connections = new Set<DatabaseSync>();
  const { exec, prepare } = DatabaseSync.prototype;
  DatabaseSync.prototype.exec = function (...args) {
    connections.add(this);
    return exec.apply(this, args);
  };
  DatabaseSync.prototype.prepare = function (...args) {
    connections.add(this);
    return prepare.apply(this, args);
  };
  let store: ReturnType<typeof opened>;
  try {
    store = opened(file);
    connections.clear();
    // Only the connection in use is left, if opening used another one.
    store.write((tx) => tx.room());
    store.read((tx) => tx.room());
  } finally {
    Object.assign(DatabaseSync.prototype, { exec, prepare });
  }
  assert.ok(connections.size > 0);
  for (const db of connections) {
    const setting = (name: string) => Object.values(db.prepare(`pragma ${name}`).get() ?? {})[0];
    assert.equal(setting('journal_mode'), 'wal');
    assert.equal(setting('synchronous'), 2, 'FULL');
    assert.equal(setting('fullfsync'), 1);
    assert.equal(setting('foreign_keys'), 1);
    assert.equal(setting('busy_timeout'), 500);
  }
  store.close();
});

// Files that can't be used.

const NEWER: [name: string, make: (file: string, t: TestContext) => void][] = [
  [
    'made by the next version',
    (file, t) => {
      const mine = closedRoom(t);
      const db = new DatabaseSync(mine);
      const { user_version } = db.prepare('pragma user_version').get() ?? {};
      db.exec(`pragma user_version = ${Number(user_version) + 1}`);
      db.close();
      copyFileSync(mine, file);
    },
  ],
  [
    'with tables we do not know, and without a write-ahead log',
    (file) => {
      const db = new DatabaseSync(file);
      db.exec(
        'create table later (a) strict; insert into later values (1)'.replace('(a)', '(a any)'),
      );
      db.exec('pragma user_version = 999');
      db.close();
    },
  ],
  [
    'whose version is still in the write-ahead log',
    (file) => {
      const db = new DatabaseSync(`${file}.source`);
      db.exec('pragma journal_mode = wal; create table later (a any) strict');
      db.exec('pragma user_version = 999');
      for (const end of ['', '-wal']) copyFileSync(`${file}.source${end}`, file + end);
      db.close();
    },
  ],
];
for (const [name, make] of NEWER) {
  test(`a newer file is refused and not touched: one ${name}`, (t) => {
    const file = join(tempFolder(t), 'newer.db');
    make(file, t);
    const before = readFileSync(file);
    for (let times = 0; times < 2; times += 1) {
      fails(file, 'storeNewer');
      assert.ok(readFileSync(file).equals(before));
    }
  });
}

test('a file that is not a database is damaged', (t) => {
  const file = join(tempFolder(t), 'notes.txt');
  for (const text of ['hello', 'This is not a database. '.repeat(400)]) {
    writeFileSync(file, text);
    fails(file, 'storeDamaged');
  }
});

test('a file of one byte is not ours, and an empty one becomes a store', (t) => {
  // SQLite takes a file of one byte for an empty one.
  const file = join(tempFolder(t), 'notes.txt');
  for (const text of ['x', '\n']) {
    writeFileSync(file, text);
    // The mode of a new file depends on the umask, and this one doesn't.
    chmodSync(file, 0o644);
    fails(file, 'storeDamaged');
    assert.equal(readFileSync(file, 'utf8'), text);
    assert.equal(statSync(file).mode & 0o777, 0o644);
    assert.deepEqual(readdirSync(dirname(file)), ['notes.txt']);
  }
  writeFileSync(file, '');
  opened(file).close();
});

/** Changes one table with its triggers out of the way, and puts them back. */
function tamper(file: string, table: string, sql: string): void {
  const db = connect(file);
  const triggers = db
    .prepare("select name, sql from sqlite_schema where type = 'trigger' and tbl_name = ?")
    .all(table);
  for (const { name } of triggers) db.exec(`drop trigger "${name}"`);
  db.exec(sql);
  for (const trigger of triggers) db.exec(String(trigger['sql']));
  db.close();
}

const DAMAGE: [name: string, table: string, sql: string][] = [
  ['the last event is gone', 'events', "delete from events where event_id = 'e_2'"],
  ['all events are gone', 'events', 'delete from events'],
  [
    'head has another hash',
    'head',
    "update head set last_hash = (select hash from events where event_id = 'e_1')",
  ],
  ['head has no hash', 'head', 'update head set last_hash = null'],
  ['head has another time', 'head', `update head set last_ts = '${at(9)}'`],
  ['head has no row', 'head', 'delete from head'],
];
for (const [name, table, sql] of DAMAGE) {
  test(`a file is damaged when ${name}`, (t) => {
    const file = closedRoom(t);
    tamper(file, table, sql);
    fails(file, 'storeDamaged');
  });
}

test('taking the triggers away and putting them back is not damage', (t) => {
  const file = closedRoom(t);
  tamper(file, 'events', 'select 1');
  tamper(file, 'head', 'select 1');
  opened(file).close();
});

test('a missing folder, or a folder in place of the file, is unavailable', (t) => {
  const folder = tempFolder(t);
  fails(join(folder, 'missing', 'room.db'), 'storeUnavailable');
  assert.equal(existsSync(join(folder, 'missing')), false);
  mkdirSync(join(folder, 'room.db'));
  fails(join(folder, 'room.db'), 'storeUnavailable');
});

test('a new file that someone else has locked is busy, and opens afterwards', (t) => {
  const file = join(tempFolder(t), 'room.db');
  const other = new DatabaseSync(file);
  other.exec('begin exclusive');
  const start = performance.now();
  fails(file, 'storeBusy');
  assert.ok(performance.now() - start < 3000);
  other.exec('rollback');
  other.close();
  opened(file).close();
});

test('opening prints nothing, whether it works or not', (t) => {
  const folder = tempFolder(t);
  writeFileSync(join(folder, 'notes.txt'), 'hello');
  const code = `
    import { openStore } from ${JSON.stringify(new URL('../src/store/store.ts', import.meta.url).href)};
    const codes = ['room.db', 'notes.txt', 'missing/room.db', '.'].map((name) => {
      const result = openStore({ file: ${JSON.stringify(folder)} + '/' + name, clock: () => new Date() });
      if (!result.ok) return result.code;
      result.value.close();
      return 'ok';
    });
    const expected = 'ok storeDamaged storeUnavailable storeUnavailable';
    if (codes.join(' ') !== expected) throw new Error(codes.join(' '));`;
  // Node's own warning about node:sqlite is turned off by whoever starts the server (D-110).
  const args = ['--disable-warning=ExperimentalWarning', '--input-type=module', '--eval', code];
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: '', stderr: '' });
});

test('head agrees with the log it was made from', (t) => {
  const db = connect(closedRoom(t));
  const { events, last_hash, last_ts, last_fence } = row(db, 'head');
  const last = row(db, 'events', "event_id = 'e_2'");
  db.close();
  assert.deepEqual([events, last_hash, last_ts, last_fence], [2, last['hash'], at(0), 3]);
});
