/** KC-110. Transactions: the time in them, what is undone, who waits, and what errors say. */
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';

import { type Timestamp, verifyChain } from '@koalacode/core';

import type { ReadTx, StoreError, WriteTx } from '../src/store/store.ts';
import {
  ANA,
  allEvents,
  at,
  contents,
  dump,
  event,
  lease,
  newRoom,
  opened,
  refuses,
  roomToken,
  SESSIONS,
  SETTINGS,
  SUBAGENTS,
  storeError,
} from './helpers.ts';

const oneLease = { changed: [lease('l_1', 1, ['src/**'])], ended: [], lastFence: 1 };

/** Everything a WriteTx can write, each valid in a room made by the helpers. */
const WRITES: [keyof WriteTx, (tx: WriteTx) => unknown][] = [
  ['createRoom', (tx) => tx.createRoom({ id: 'r_2', settings: SETTINGS })],
  ['saveSettings', (tx) => tx.saveSettings({ ...SETTINGS, roomName: 'Other' })],
  ['addMember', (tx) => tx.addMember({ ...ANA, id: 'm_zoe', name: 'zoe' })],
  ['saveMember', (tx) => tx.saveMember({ ...ANA, name: 'anna' })],
  ['addSession', (tx) => tx.addSession({ ...SESSIONS[0], sessionId: 's_9' } as never)],
  ['endSession', (tx) => tx.endSession('s_1')],
  ['addSubagent', (tx) => tx.addSubagent({ ...SUBAGENTS[0], subagentId: 'a_9' } as never)],
  ['append', (tx) => tx.append(event('e_9'))],
  ['applyLeases', (tx) => tx.applyLeases(oneLease)],
];
const READS: [keyof ReadTx, (tx: ReadTx) => unknown][] = [
  ['room', (tx) => tx.room()],
  ['member', (tx) => tx.member('m_ana')],
  ['members', (tx) => tx.members()],
  ['sessions', (tx) => tx.sessions()],
  ['subagents', (tx) => tx.subagents()],
  ['events', (tx) => tx.events({ after: null, limit: 1 })],
  ['lastHash', (tx) => tx.lastHash()],
  ['leaseTable', (tx) => tx.leaseTable()],
];

// Time.

test('now is the clock, and stays the same for the whole transaction', (t) => {
  const { file } = newRoom(t);
  let seconds = 0;
  const store = opened(file, () => new Date(at(seconds++)));
  t.after(() => store.close());
  store.write((tx) => {
    const { now } = tx;
    assert.equal(tx.append(event('e_1')).ts, now);
    assert.equal(tx.append(event('e_2')).ts, now);
    assert.equal(tx.leaseTable().now, now);
    assert.equal(tx.now, now);
  });
  const later = store.read((tx) => [tx.now, tx.leaseTable().now]);
  assert.equal(later[0], later[1]);
  assert.ok(String(later[0]) > at(0));
});

test('now never goes back behind the last event, also after the file is opened again', (t) => {
  const room = newRoom(t);
  const times = (store = room.store): Timestamp[] => [
    store.read((tx) => tx.now),
    store.write((tx) => tx.now),
    store.read((tx) => tx.leaseTable().now),
  ];
  room.clock.now = new Date(at(100));
  room.store.write((tx) => tx.append(event('e_1')));
  room.clock.now = new Date(at(40));
  assert.deepEqual(times(), [at(100), at(100), at(100)]);
  assert.equal(room.store.write((tx) => tx.append(event('e_2'))).ts, at(100));
  assert.deepEqual(times(room.open()), [at(100), at(100), at(100)]);
  room.clock.now = new Date(at(101));
  assert.deepEqual(times(), [at(101), at(101), at(101)]);
  assert.equal(verifyChain(allEvents(room.store), null).ok, true);
});

test('a clock without a valid time fails, and nothing is written', (t) => {
  const room = newRoom(t);
  const valid = room.clock.now;
  // Once in an empty log, and once with an event, whose time must not stand in for the clock's.
  for (const id of ['e_1', 'e_2']) {
    const before = dump(room.raw);
    room.clock.now = new Date(Number.NaN);
    storeError(() => room.store.write((tx) => tx.append(event(id))), 'failed');
    storeError(() => room.store.write((tx) => tx.endSession('s_1')), 'failed');
    storeError(() => room.store.read((tx) => tx.now), 'failed');
    assert.deepEqual(dump(room.raw), before);
    room.clock.now = valid;
    room.store.write((tx) => tx.append(event(id)));
  }
});

// All or nothing.

test('read and write return what the work returns', (t) => {
  const { store } = newRoom(t);
  const value = { any: ['thing'] };
  assert.equal(
    store.read(() => value),
    value,
  );
  assert.equal(
    store.write(() => value),
    value,
  );
  assert.equal(
    store.write(() => undefined),
    undefined,
  );
});

test('work that throws changes nothing, and its own error comes out', (t) => {
  const room = newRoom(t);
  const first = room.store.write((tx) => tx.append(event('e_1')));
  const before = dump(room.raw);
  const stop = new Error('stop');
  assert.throws(
    () =>
      room.store.write((tx) => {
        for (const [name, work] of WRITES) if (name !== 'createRoom') work(tx);
        assert.equal(tx.leaseTable().lastFence, 1);
        assert.notEqual(tx.lastHash(), first.hash);
        throw stop;
      }),
    (error) => error === stop,
  );
  assert.deepEqual(dump(room.raw), before);
  // The hash and the fence are those from before.
  room.store.write((tx) => {
    assert.equal(tx.append(event('e_2')).prev_hash, first.hash);
    tx.applyLeases(oneLease);
  });
  assert.throws(
    () =>
      room.store.read(() => {
        throw stop;
      }),
    (error) => error === stop,
  );
  assert.equal(allEvents(room.store).length, 2);
});

test('work that returns a promise is refused and undone, also what it does later', async (t) => {
  const room = newRoom(t);
  let late: Promise<unknown> = Promise.resolve();
  refuses(room, (tx) => {
    tx.append(event('e_1'));
    late = (async () => {
      tx.applyLeases(oneLease);
      await null;
      tx.append(event('e_2'));
    })();
    return late;
  });
  const before = dump(room.raw);
  await assert.rejects(late);
  assert.deepEqual(dump(room.raw), before);
  room.store.write((tx) => tx.append(event('e_1')));
  assert.equal(allEvents(room.store).length, 1);
});

test('a transaction inside write is refused', (t) => {
  const room = newRoom(t);
  const inner = () => assert.fail('the inner work ran');
  for (const nested of ['read', 'write'] as const) {
    refuses(room, (tx) => {
      tx.append(event('e_1'));
      room.store[nested](inner);
    });
  }
  room.store.write((tx) => tx.append(event('e_1')));
  assert.equal(allEvents(room.store).length, 1);
});

test('a transaction object is useless once its transaction has ended', (t) => {
  const room = newRoom(t);
  const { store } = room;
  const kept: Record<string, WriteTx> = {};
  store.write((tx) => {
    kept['committed'] = tx;
  });
  assert.throws(() =>
    store.write((tx) => {
      kept['undone'] = tx;
      throw new Error('stop');
    }),
  );
  store.read((tx) => {
    kept['read'] = tx as WriteTx;
  });
  const before = dump(room.raw);
  for (const [which, old] of Object.entries(kept)) {
    const calls = which === 'read' ? READS : [...READS, ...WRITES];
    for (const [name, call] of calls) {
      const used = () => storeError(() => call(old));
      assert.doesNotThrow(used, `${which} ${name}`);
      // Another transaction must not bring it back.
      assert.doesNotThrow(() => store.write(used), `${which} ${name} in write`);
      assert.doesNotThrow(() => store.read(used), `${which} ${name} in read`);
    }
  }
  assert.deepEqual(dump(room.raw), before);
});

// Reading.

test('nothing can be written inside read', (t) => {
  const room = newRoom(t);
  const before = dump(room.raw);
  for (const [name, work] of WRITES) {
    assert.throws(() => room.store.read((tx) => work(tx as WriteTx)), name);
    storeError(() => room.store.read(() => room.store.write(work)));
  }
  // Nor when the work catches the error.
  room.store.read((tx) => {
    for (const [, work] of WRITES) {
      try {
        work(tx as WriteTx);
      } catch {}
    }
  });
  assert.deepEqual(dump(room.raw), before);
  room.store.write((tx) => tx.append(event('e_1')));
});

test('a read sees one moment, whatever others write meanwhile', (t) => {
  const { store, open } = newRoom(t);
  const other = open();
  const before = contents(store);
  store.read((tx) => {
    // Before anything is read, because the moment is that of `now`.
    other.write((theirs) => {
      theirs.append(event('e_1'));
      theirs.saveMember({ ...ANA, name: 'zoe' });
      theirs.applyLeases(oneLease);
    });
    assert.equal(tx.lastHash(), null);
    assert.deepEqual(tx.events({ after: null, limit: 10 }), []);
    assert.deepEqual(tx.members(), before.members);
    assert.deepEqual(tx.leaseTable(), before.leases);
  });
  assert.deepEqual(contents(store), contents(other));
  assert.equal(contents(store).leases.lastFence, 1);
});

// Two at once.

test('a second writer waits, is told busy, and can write once the first is done', (t) => {
  const { store, open } = newRoom(t);
  const other = open();
  store.write((tx) => {
    tx.append(event('e_1'));
    const start = performance.now();
    // It only reads, so it is the lock at the start that stops it.
    storeError(() => other.write(() => assert.fail('the second writer ran')), 'busy');
    const waited = performance.now() - start;
    assert.ok(waited > 400 && waited < 1500, `${waited} ms`);
    // Reading never waits.
    assert.equal(
      other.read((theirs) => theirs.lastHash()),
      null,
    );
  });
  const second = other.write((tx) => tx.append(event('e_2')));
  assert.equal(second.prev_hash, allEvents(store)[0]?.hash);
  assert.deepEqual(allEvents(store), allEvents(other));
});

test('a writer gets its turn when the lock is free in time', async (t) => {
  const { store, file } = newRoom(t);
  const worker = new Worker(
    `const { DatabaseSync } = require('node:sqlite');
     const { parentPort, workerData } = require('node:worker_threads');
     const db = new DatabaseSync(workerData);
     db.exec('begin immediate');
     parentPort.postMessage('locked');
     Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
     db.exec('rollback');
     db.close();`,
    { eval: true, workerData: file },
  );
  const exited = new Promise((resolve) => worker.once('exit', resolve));
  await new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  assert.doesNotThrow(() => store.write((tx) => tx.append(event('e_1'))));
  assert.equal(allEvents(store).length, 1);
  await exited;
});

test('a closed store says so, and can be closed twice', (t) => {
  const { store } = newRoom(t);
  store.close();
  store.close();
  storeError(() => store.read((tx) => tx.now), 'closed');
  storeError(() => store.write((tx) => tx.now), 'closed');
});

// What errors say.

test('an error holds no SQL, no path and no stored text', (t) => {
  const room = newRoom(t);
  const { store, file, folder, clock } = room;
  store.write((tx) => {
    tx.append(event('e_marker'));
    tx.addMember({ ...ANA, id: 'm_marker', name: 'marker' });
  });
  const other = room.open();
  const errors: StoreError[] = [
    storeError(() => store.write((tx) => tx.append(event('e_marker')))),
    storeError(() => store.write((tx) => tx.append(event('e_2', { client: roomToken as never })))),
    storeError(() => store.write((tx) => tx.addMember({ ...ANA, id: 'm_marker', name: 'zoe' }))),
    storeError(() => store.write((tx) => tx.saveMember({ ...ANA, name: 'marker' }))),
    storeError(() => store.write((tx) => tx.createRoom({ id: 'r_marker', settings: SETTINGS }))),
    storeError(() => store.write((tx) => tx.applyLeases({ ...oneLease, lastFence: 7 }))),
    storeError(() => store.write(async () => 'marker')),
    storeError(() => store.write(() => store.read(() => 'marker'))),
    storeError(() => store.write(() => other.write(() => 'marker')), 'busy'),
  ];
  clock.now = new Date(Number.NaN);
  errors.push(storeError(() => store.read((tx) => tx.now)));
  store.close();
  errors.push(storeError(() => store.read((tx) => tx.now)));

  for (const error of errors) {
    const label = `${error.code}: ${error.message}`;
    assert.ok(error instanceof Error && error.message.trim().length > 0, label);
    assert.equal('cause' in error, false, label);
    // Every own property, the ones that are not enumerable too. The stack names source files.
    const all = Object.getOwnPropertyNames(error)
      .map((name) => String(error[name as keyof StoreError]))
      .join('\n');
    for (const text of [file, folder, basename(folder), roomToken, 'marker']) {
      assert.ok(!all.includes(text), label);
    }
    assert.doesNotMatch(
      error.message,
      /sqlite|constraint|\b(?:select|insert into|delete from|create table|pragma|begin immediate)\b|\bevents\.|database is locked/i,
      label,
    );
  }
});
