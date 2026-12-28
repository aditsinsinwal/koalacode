/** KC-110. The less usual files, calls and rows that the store has to refuse, or has to take. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, copyFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';

import {
  AGENT_CLIENTS,
  CHANNELS,
  EVENT_CLIENTS,
  HANDOFF_STATES,
  type Handoff,
  LEASE_STATES,
  type Lease,
  MEMBER_STATES,
  ROLES,
  TASK_STATES,
  type Task,
} from '@koalacode/core';

import { openStore } from '../src/store/store.ts';
import {
  ANA,
  allEvents,
  at,
  byFence,
  connect,
  contents,
  databaseRefuses,
  dump,
  event,
  insertEvent,
  lease,
  newRoom,
  opened,
  pending,
  type Room,
  refuses,
  SETTINGS,
  seal,
  storeError,
  tempFolder,
} from './helpers.ts';

const open = (file: string) => openStore({ file, clock: () => new Date(at(0)) });
const modeOf = (file: string) => (statSync(file).mode & 0o777).toString(8);
const onPosix = { skip: process.platform === 'win32' };

// Files.

/** Files that opening has to leave alone, with the code it gives. */
const FOREIGN: [name: string, code: string, sql: string][] = [
  ['of another program', 'storeDamaged', 'create table notes (text)'],
  [
    'of another program that uses a write-ahead log',
    'storeDamaged',
    'pragma journal_mode = wal; create table notes (text)',
  ],
  [
    'of another program that numbers its versions too',
    'storeDamaged',
    'create table notes (text); pragma user_version = 1',
  ],
  ['of a newer version', 'storeNewer', 'create table later (a); pragma user_version = 999'],
];
for (const [name, code, sql] of FOREIGN) {
  test(`a file ${name} is not touched, and neither is its mode`, onPosix, (t) => {
    const file = join(tempFolder(t), 'notes.db');
    const db = new DatabaseSync(file);
    db.exec(sql);
    db.close();
    chmodSync(file, 0o644);
    const before = readFileSync(file);
    assert.deepEqual(open(file), { ok: false, code });
    assert.ok(readFileSync(file).equals(before));
    assert.equal(modeOf(file), '644');
  });
}

test('an empty file is a new one', (t) => {
  const file = join(tempFolder(t), 'room.db');
  writeFileSync(file, '');
  const store = opened(file);
  store.write((tx) => tx.createRoom({ id: 'r_1', settings: SETTINGS }));
  store.close();
  const again = opened(file);
  assert.equal(contents(again).room?.id, 'r_1');
  again.close();
});

test('a file that others could read is closed to them, with its log', onPosix, (t) => {
  const { file, folder, store, raw } = newRoom(t);
  const copy = join(folder, 'copy.db');
  // Copied while it is open, so the last changes are still in the log.
  for (const end of ['', '-wal', '-shm']) {
    copyFileSync(file + end, copy + end);
    chmodSync(copy + end, 0o666);
  }
  const restored = opened(copy);
  assert.deepEqual(contents(restored), contents(store));
  for (const end of ['', '-wal', '-shm']) assert.equal(modeOf(copy + end), '600', end);
  restored.close();
  raw.close();
});

test('a name that means something to SQLite is a file like any other', (t) => {
  const folder = tempFolder(t);
  const before = process.cwd();
  process.chdir(folder);
  try {
    for (const name of [':memory:', 'file:room.db?mode=memory']) {
      opened(name).close();
      assert.ok(statSync(join(folder, name)).size > 0, name);
    }
  } finally {
    process.chdir(before);
  }
});

/** Runs `work` with every connection that is used, and with `before` ahead of each `exec`. */
function watched(work: () => void, before: (sql: string) => void = () => {}): Set<DatabaseSync> {
  const seen = new Set<DatabaseSync>();
  const { exec, prepare } = DatabaseSync.prototype;
  DatabaseSync.prototype.exec = function (sql) {
    seen.add(this);
    before(sql);
    return exec.call(this, sql);
  };
  DatabaseSync.prototype.prepare = function (...args) {
    seen.add(this);
    return prepare.apply(this, args);
  };
  try {
    work();
  } finally {
    Object.assign(DatabaseSync.prototype, { exec, prepare });
  }
  return seen;
}

test('no connection stays open when opening fails', (t) => {
  const folder = tempFolder(t);
  const path = (name: string) => join(folder, name);
  writeFileSync(path('text'), 'hello');
  for (const [name, , sql] of FOREIGN) {
    const db = new DatabaseSync(path(name));
    db.exec(sql);
    db.close();
  }
  // This one can be read but not written, so opening fails later than for the others.
  const other = new DatabaseSync(path('locked'));
  other.exec('begin immediate');
  for (const name of ['text', 'locked', ...FOREIGN.map(([foreign]) => foreign)]) {
    const used = watched(() => assert.equal(open(path(name)).ok, false, name));
    assert.equal(used.size, name === 'locked' ? 2 : 1, name);
    for (const db of used) assert.equal(db.isOpen, false, name);
  }
  other.close();
});

test('a new file is closed to others from its first moment', onPosix, (t) => {
  const file = join(tempFolder(t), 'room.db');
  const modes = new Set<string>();
  const mask = process.umask(0);
  try {
    watched(
      () => opened(file).close(),
      () => modes.add(modeOf(file)),
    );
  } finally {
    process.umask(mask);
  }
  assert.deepEqual([...modes], ['600']);
});

test('a migration that another process ran in the meantime is not run again', (t) => {
  const file = join(tempFolder(t), 'room.db');
  let others = 0;
  watched(
    () => opened(file).close(),
    (sql) => {
      if (sql !== 'begin immediate' || others > 0) return;
      others += 1;
      opened(file).close();
    },
  );
  assert.equal(others, 1);
});

test('a migration that is cut short leaves nothing behind', (t) => {
  const file = join(tempFolder(t), 'room.db');
  const stop = (sql: string) => {
    if (sql.startsWith('pragma user_version =')) throw new Error('stop');
  };
  watched(() => assert.equal(open(file).ok, false), stop);
  const db = connect(file);
  assert.deepEqual(dump(db), {});
  db.close();
  opened(file).close();
});

test('a file is damaged when head counts another number of events', (t) => {
  const { raw, file } = twoEvents(t);
  raw.exec('drop trigger head_update_log; update head set events = 5');
  assert.deepEqual(open(file), { ok: false, code: 'storeDamaged' });
});

test('several processes can open a new file at once', async (t) => {
  const file = join(tempFolder(t), 'room.db');
  const code = `
    import { openStore } from ${JSON.stringify(new URL('../src/store/store.ts', import.meta.url).href)};
    const result = openStore({ file: ${JSON.stringify(file)}, clock: () => new Date() });
    process.exitCode = result.ok ? 0 : result.code === 'storeBusy' ? 3 : 1;
    if (result.ok) result.value.close();`;
  const args = ['--disable-warning=ExperimentalWarning', '--input-type=module', '--eval', code];
  const exits = await Promise.all(
    Array.from({ length: 4 }, () => {
      const child = spawn(process.execPath, args, { stdio: 'inherit' });
      return new Promise((resolve) => child.once('exit', resolve));
    }),
  );
  // Being told to try again is fine. Damage is not.
  assert.ok(exits.includes(0) && exits.every((exit) => exit === 0 || exit === 3), `${exits}`);
  opened(file).close();
});

// Calls.

test('a page has a limit that is a whole number of at least 1', (t) => {
  const { store } = newRoom(t);
  store.write((tx) => tx.append(event('e_1')));
  for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1' as never]) {
    storeError(() => store.read((tx) => tx.events({ after: null, limit })), 'invariant');
    storeError(() => store.read((tx) => tx.eventsBefore({ before: null, limit })), 'invariant');
  }
});

test('an event that does not exist is no place in the log, in either direction', (t) => {
  const { store } = newRoom(t);
  store.write((tx) => tx.append(event('e_1')));
  assert.equal(
    store.read((tx) => tx.events({ after: 'e_none', limit: 1 })),
    null,
  );
  assert.equal(
    store.read((tx) => tx.eventsBefore({ before: 'e_none', limit: 1 })),
    null,
  );
});

test('a transaction inside read is refused, and so is a promise', (t) => {
  const { store } = newRoom(t);
  for (const nested of ['read', 'write'] as const) {
    const inner = () => assert.fail('the inner work ran');
    storeError(() => store.read(() => store[nested](inner)), 'invariant');
  }
  storeError(() => store.read(async () => 1), 'invariant');
  assert.equal(
    store.read((tx) => tx.lastHash()),
    null,
  );
});

test('close inside a transaction is refused and changes nothing', (t) => {
  const { store } = newRoom(t);
  store.read((tx) => {
    storeError(() => store.close(), 'invariant');
    assert.equal(tx.members().length, 3);
  });
  store.write((tx) => {
    storeError(() => store.close(), 'invariant');
    tx.append(event('e_1'));
  });
  assert.equal(allEvents(store).length, 1);
});

test('after a refused change nothing of the transaction is kept, even when work goes on', (t) => {
  const room = newRoom(t);
  refuses(
    room,
    (tx) => {
      tx.append(event('e_1'));
      storeError(() => tx.addMember(ANA), 'invariant');
      storeError(() => tx.append(event('e_2')), 'invariant');
    },
    'invariant',
  );
});

test('a clock that throws, or is past the year 9999, fails', (t) => {
  const room = newRoom(t);
  room.store.write((tx) => tx.append(event('e_1')));
  const far = opened(room.file, () => new Date(Date.UTC(10_000, 0)));
  const broken = opened(room.file, () => {
    throw new Error('stop');
  });
  for (const store of [far, broken]) {
    storeError(() => store.read((tx) => tx.now), 'failed');
    storeError(() => store.write((tx) => tx.append(event('e_2'))), 'failed');
    store.close();
  }
  assert.equal(allEvents(room.store).length, 1);
});

const A = lease('l_a', 1, ['src/**']);
const LISTS: [name: string, changed: Lease[], ended: string[]][] = [
  ['ends a lease that does not exist', [], ['l_z']],
  ['ends a lease twice', [], ['l_a', 'l_a']],
  ['ends and changes one lease', [{ ...A, fence: 2 }], ['l_a']],
  ['changes one lease twice', [A, { ...A, fence: 2, globs: ['docs/**'] }], []],
];
for (const [name, changed, ended] of LISTS) {
  test(`the store refuses a change that ${name}`, (t) => {
    const room = newRoom(t);
    room.store.write((tx) => tx.applyLeases({ changed: [A], ended: [], lastFence: 1 }));
    const lastFence = Math.max(1, ...changed.map(({ fence }) => fence));
    refuses(room, (tx) => tx.applyLeases({ changed, ended, lastFence }), 'invariant');
  });
}

test('an expired lease stays until it is ended', (t) => {
  const { store, clock } = newRoom(t);
  store.write((tx) => tx.applyLeases({ changed: [A], ended: [], lastFence: 1 }));
  clock.now = new Date(at(999_999));
  assert.deepEqual(contents(store).leases.leases, [A]);
});

// Rows. The database's lists are written out in a migration, so they could fall behind core's.

test('the database knows every role, state, client and channel that core knows', (t) => {
  const { store } = newRoom(t);
  store.write((tx) => {
    for (const role of ROLES) tx.addMember({ ...ANA, id: `m_${role}`, name: role, role });
    for (const state of MEMBER_STATES)
      tx.addMember({ ...ANA, id: `m_${state}`, name: state, state });
    for (const client of AGENT_CLIENTS) {
      tx.addSession({ sessionId: `s_${client}`, client, memberId: 'm_ana', ended: true });
    }
    for (const client of EVENT_CLIENTS) tx.append(event(`e_${client}`, { client }));
    for (const channel of CHANNELS) tx.append(event(`e_${channel}`, { channel }));
  });
  const leases = LEASE_STATES.map((state, i) =>
    lease(`l_${state}`, i + 1, ['a'], state === 'pending' ? pending : {}),
  );
  const lastFence = leases.length;
  store.write((tx) => tx.applyLeases({ changed: leases, ended: [], lastFence }));
  assert.deepEqual(byFence(contents(store).leases), leases);
});

test('the database knows every task and handoff state that core knows', (t) => {
  const { store } = newRoom(t);
  const by = { createdBy: 'human:m_ana', onBehalfOf: 'human:m_ana', createdAt: at(0) } as const;
  const tasks = TASK_STATES.map((state): Task => {
    const none = { text: '', assigneeId: null, globs: [], branch: null };
    return { ...by, ...none, id: `t_${state}`, title: 'x', state, updatedAt: at(0) };
  });
  const handoffs = HANDOFF_STATES.flatMap((state) =>
    [...AGENT_CLIENTS, null].flatMap((client) =>
      CHANNELS.map((channel): Handoff => {
        const none = { done: '', remaining: '', openQuestions: '', leaseIds: [] };
        const about = { taskId: null, branch: null, commit: null, worktree: null };
        const acceptedAt = state === 'accepted' ? at(0) : null;
        const to = { memberId: 'm_ana', client };
        const id = `h_${state}_${client}_${channel}`;
        return { ...by, ...none, ...about, id, to, channel, state, draftedBy: 'agent', acceptedAt };
      }),
    ),
  );
  store.write((tx) => {
    for (const task of tasks) tx.memory.addTask(task);
    for (const handoff of handoffs) tx.memory.addHandoff(handoff);
  });
  assert.deepEqual(store.read((tx) => tx.memory.tasks()).reverse(), tasks);
  assert.deepEqual(store.read((tx) => tx.memory.handoffs()).reverse(), handoffs);
});

for (const ts of [
  '2027-03-04T09:00:00Z',
  '2027-03-04T09:00:00.000+00:00',
  '2027-03-04 09:00:00.000Z',
  '2027-03-04T09:00:00.0000Z',
  '+012027-03-04T09:00:00.000Z',
  'soon',
  '',
]) {
  test(`the database refuses an event with the time "${ts}"`, (t) => {
    databaseRefuses(newRoom(t), (db) => insertEvent(db, seal({}, null, ts)));
  });
}

test('the database refuses settings that are not JSON', (t) => {
  databaseRefuses(newRoom(t), (db) => db.exec("update room set settings = 'x'"));
});

test('the database refuses a session that is neither ended nor going on', (t) => {
  databaseRefuses(newRoom(t), (db) => db.exec('update sessions set ended = 2'));
});

test('a lease that is pending does not have one glob twice either', (t) => {
  const twice = lease('l_a', 1, ['src/**', 'SRC/**'], pending);
  const change = { changed: [twice], ended: [], lastFence: 1 };
  refuses(newRoom(t), (tx) => tx.applyLeases(change), 'invariant');
});

/** Two events, a second apart. */
function twoEvents(t: TestContext): Room {
  const room = newRoom(t);
  for (const id of ['e_1', 'e_2']) {
    room.store.write((tx) => tx.append(event(id)));
    room.clock.now = new Date(at(1));
  }
  return room;
}

test('the database refuses an event that skips a number', (t) => {
  const room = twoEvents(t);
  const hash = room.store.read((tx) => tx.lastHash());
  databaseRefuses(room, (db) =>
    db
      .prepare('insert into events (seq, body) values (100, ?)')
      .run(JSON.stringify(seal({}, hash, at(5)))),
  );
});

for (const [name, sql] of [
  ['the hash of an older event', "last_hash = (select hash from events where event_id = 'e_1')"],
  ['a later time', `last_ts = '${at(9)}'`],
  ['a higher count', 'events = events + 1'],
  [
    'everything of an older event',
    "(events, last_hash, last_ts) = (select seq, hash, ts from events where event_id = 'e_1')",
  ],
]) {
  test(`head can't get ${name}`, (t) => {
    databaseRefuses(twoEvents(t), (db) => db.exec(`update head set ${sql}`));
  });
}

test('no way to update a pending lease makes a glob live twice', (t) => {
  const room = newRoom(t);
  const leases = [A, lease('l_b', 2, ['SRC/**'], pending)];
  room.store.write((tx) => tx.applyLeases({ changed: leases, ended: [], lastFence: 2 }));
  const revive = "leases set state = 'live', reserved_for = null where id = 'l_b'";
  for (const verb of ['update', 'update or replace', 'update or ignore']) {
    try {
      room.raw.exec(`${verb} ${revive}`);
    } catch {
      // Refusing it is right, and so is ignoring it.
    }
    assert.deepEqual(byFence(contents(room.store).leases), leases, verb);
  }
});

test('event numbers go on when older events have been removed', (t) => {
  // The database allows this only up to a signed checkpoint, so the trigger has to go first.
  const room = twoEvents(t);
  const [, last] = allEvents(room.store);
  room.raw.exec('drop trigger events_delete; delete from events');
  const third = room.store.write((tx) => tx.append(event('e_3')));
  assert.equal(third.prev_hash, last?.hash);
  assert.deepEqual(dump(room.raw)['events']?.length, 1);
  assert.equal(room.raw.prepare('select seq from events').get()?.['seq'], 3);
});
