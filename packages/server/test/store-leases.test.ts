/** KC-110. Leases: what applyLeases writes, and what the database refuses from anyone. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Lease, LeaseChange } from '@koalacode/core';

import {
  allEvents,
  at,
  byFence,
  databaseRefuses,
  dump,
  event,
  insert,
  lease,
  newRoom,
  pending,
  type Room,
  refuses,
  row,
  storeError,
} from './helpers.ts';

const change = (changed: Lease[], lastFence: number, ended: string[] = []): LeaseChange => ({
  changed,
  ended,
  lastFence,
});
const apply = ({ store }: Room, ...args: Parameters<typeof change>) =>
  store.write((tx) => tx.applyLeases(change(...args)));
const table = ({ store }: Room) => store.read((tx) => tx.leaseTable());

const A = lease('l_a', 1, ['src/**', 'docs/**']);
const B = lease('l_b', 2, ['lib/**'], { holder: 'agent:codex:s_3', memberId: 'm_ana' });
const C = lease('l_c', 3, ['test/**'], pending);

/** Two live leases and a pending one. */
function threeLeases(t: Parameters<typeof newRoom>[0]): Room {
  const room = newRoom(t);
  apply(room, [A, B, C], 3);
  return room;
}

test('leaseTable is what the arbiter takes, in a new room and with leases', (t) => {
  const room = newRoom(t);
  const names = new Map([
    ['m_sam', 'sam'],
    ['m_ana', 'ana'],
    ['m_kim', 'kim'],
  ]);
  assert.deepEqual(table(room), { leases: [], lastFence: 0, names, now: at(0) });
  apply(room, [A, B, C], 3);
  const { leases, ...rest } = table(room);
  assert.deepEqual(byFence({ leases }), [A, B, C]);
  assert.deepEqual(rest, { lastFence: 3, names, now: at(0) });
});

test('globs keep their order and spelling, and every field comes back', (t) => {
  const room = newRoom(t);
  const globs = ['src/Z/**', 'SRC/a/**', 'docs/e\u0301.md', 'docs/🐨.md', 'B', 'a', '**/*.md'];
  const full = lease('l_a', 4, globs, {
    ...pending,
    holder: 'human:m_sam',
    reservedFor: 'm_ana',
    taskId: 't_1',
    grantedAt: at(-7),
    expiresAt: at(9),
  });
  apply(room, [full], 4);
  assert.deepEqual(table(room).leases, [full]);
  const fewer = { ...full, globs: globs.filter((_, i) => i !== 1) };
  apply(room, [fewer], 4);
  assert.deepEqual(table(room).leases, [fewer]);
});

// Changes that move globs. In each, some order of writing would break a rule on the way.
const MOVES: [name: string, changed: Lease[], ended: string[], after: Lease[]][] = [
  [
    'a new lease takes one glob of another',
    [{ ...A, globs: ['docs/**'] }, lease('l_d', 4, ['src/**'])],
    [],
    [{ ...A, globs: ['docs/**'] }, B, C, lease('l_d', 4, ['src/**'])],
  ],
  [
    'the new lease is listed first',
    [lease('l_d', 4, ['src/**']), { ...A, globs: ['docs/**'] }],
    [],
    [{ ...A, globs: ['docs/**'] }, B, C, lease('l_d', 4, ['src/**'])],
  ],
  [
    'a new lease takes the globs of one that ends',
    [lease('l_d', 4, ['DOCS/**', 'src/**'])],
    ['l_a'],
    [B, C, lease('l_d', 4, ['DOCS/**', 'src/**'])],
  ],
  [
    'two leases swap their globs',
    [
      { ...A, globs: B.globs, fence: 4 },
      { ...B, globs: A.globs, fence: 5 },
    ],
    [],
    [C, { ...A, globs: B.globs, fence: 4 }, { ...B, globs: A.globs, fence: 5 }],
  ],
  [
    'new fences are listed highest first',
    [
      { ...B, fence: 5 },
      { ...A, fence: 4 },
    ],
    [],
    [C, { ...A, fence: 4 }, { ...B, fence: 5 }],
  ],
  [
    'a pending lease is taken over with the globs of a live one',
    [
      { ...A, globs: ['src/**'] },
      { ...C, state: 'live', reservedFor: null, globs: ['test/**', 'docs/**'], fence: 4 },
    ],
    [],
    [
      { ...A, globs: ['src/**'] },
      B,
      { ...C, state: 'live', reservedFor: null, globs: ['test/**', 'docs/**'], fence: 4 },
    ],
  ],
  [
    'a live lease becomes pending and keeps its fence',
    [{ ...A, ...pending, expiresAt: at(1800) }],
    [],
    [{ ...A, ...pending, expiresAt: at(1800) }, B, C],
  ],
  [
    'a lease is renewed',
    [{ ...A, expiresAt: at(7200) }],
    [],
    [{ ...A, expiresAt: at(7200) }, B, C],
  ],
  ['everything ends', [], ['l_a', 'l_b', 'l_c'], []],
  ['nothing changes', [], [], [A, B, C]],
];
for (const [name, changed, ended, after] of MOVES) {
  test(`one change: ${name}`, (t) => {
    const room = threeLeases(t);
    const lastFence = Math.max(3, ...changed.map(({ fence }) => fence));
    apply(room, changed, lastFence, ended);
    assert.deepEqual(byFence(table(room)), after);
    assert.equal(table(room).lastFence, lastFence);
  });
}

test('a pending lease and a live one can have the same glob', (t) => {
  const room = threeLeases(t);
  const waiting = lease('l_d', 4, ['SRC/**'], pending);
  apply(room, [waiting], 4);
  assert.deepEqual(byFence(table(room)), [A, B, C, waiting]);
});

const other = (over: Partial<Lease> = {}, fence = 4, globs = ['new/**']) =>
  lease('l_d', fence, globs, over);
const REFUSED: [name: string, changed: Lease[], lastFence: number][] = [
  ['an unknown state', [other({ state: 'paused' as Lease['state'] })], 4],
  ['live and kept for someone', [other({ reservedFor: 'm_sam' })], 4],
  ['pending and kept for nobody', [other({ state: 'pending' })], 4],
  ['the fence of another lease', [other({}, 2)], 3],
  ['a changed fence that is lower', [{ ...C, fence: 1 }], 3],
  ['a changed fence that another lease has', [{ ...A, fence: 3 }], 3],
  ['a glob of another live lease', [other({}, 4, ['new/**', 'lib/**'])], 4],
  ['such a glob in another case', [other({}, 4, ['LIB/**'])], 4],
  ['such a glob with more stars', [other({}, 4, ['lib/**/**'])], 4],
  ['a pending glob that becomes live twice', [other(), { ...C, ...other({}, 5), id: 'l_c' }], 5],
  ['an unknown member', [other({ memberId: 'm_zoe' })], 4],
  ['kept for an unknown member', [other({ state: 'pending', reservedFor: 'm_zoe' })], 4],
  ['a last fence that is too high', [other()], 5],
  ['a last fence that is too low', [other()], 3],
  ['another last fence without a new lease', [], 4],
  ['a lower last fence without a new lease', [], 2],
];
for (const [name, changed, lastFence] of REFUSED) {
  test(`the store refuses ${name}`, (t) => {
    const room = threeLeases(t);
    // l_a goes first, so the whole change has to be undone.
    const all = changed.some(({ id }) => id === 'l_a')
      ? changed
      : [{ ...A, globs: ['x'] }, ...changed];
    refuses(room, (tx) => tx.applyLeases(change(all, lastFence)), 'invariant');
    assert.deepEqual(byFence(table(room)), [A, B, C]);
  });
}

test('two spellings of one name in Unicode are one glob', (t) => {
  const room = newRoom(t);
  apply(room, [lease('l_a', 1, ['docs/\u00e9.md'])], 1);
  refuses(
    room,
    (tx) => tx.applyLeases(change([other({}, 2, ['docs/e\u0301.md'])], 2)),
    'invariant',
  );
});

test('the first fence is at least 1', (t) => {
  for (const fence of [0, -1]) {
    refuses(newRoom(t), (tx) => tx.applyLeases(change([other({}, fence)], fence)), 'invariant');
    refuses(newRoom(t), (tx) => tx.applyLeases(change([other({}, fence)], 0)), 'invariant');
  }
});

test('a fence is not used again after its lease has ended', (t) => {
  const room = threeLeases(t);
  apply(room, [], 3, ['l_a', 'l_b', 'l_c']);
  assert.equal(table(room).lastFence, 3);
  for (const fence of [1, 3]) {
    refuses(room, (tx) => tx.applyLeases(change([other({}, fence)], 3)), 'invariant');
  }
  apply(room, [other()], 4);
  assert.deepEqual(table(room).leases, [other()]);
});

test('a lease that changes does not get the fence of one that has ended', (t) => {
  const room = threeLeases(t);
  apply(room, [], 3, ['l_c']);
  refuses(room, (tx) => tx.applyLeases(change([{ ...A, fence: 3 }], 3)), 'invariant');
  databaseRefuses(room, (db) => db.exec("update leases set fence = 3 where id = 'l_a'"));
});

test('a refused change leaves nothing behind, also when the caller catches the error', (t) => {
  const room = threeLeases(t);
  const before = dump(room.raw);
  // Whether the transaction may go on after this is not specified. Half a change may never stay.
  try {
    room.store.write((tx) => {
      storeError(() => tx.applyLeases(change([other(), lease('l_e', 5, ['lib/**'])], 5, ['l_a'])));
    });
  } catch {}
  assert.deepEqual(dump(room.raw), before);
});

test('a change that is not even a lease ends the transaction for good', (t) => {
  const room = threeLeases(t);
  const broken = [{ ...other(), globs: null }, { ...other(), globs: [5] }, null];
  for (const wrong of broken) {
    refuses(
      room,
      (tx) => {
        try {
          // The first lease is gone by the time the second one fails.
          tx.applyLeases(change([wrong as never], 4, ['l_a']));
        } catch {}
        // Nothing more runs, and nothing is committed.
        storeError(() => tx.room(), 'invariant');
      },
      'invariant',
    );
  }
});

test('leases and events of one transaction are undone together', (t) => {
  const room = threeLeases(t);
  refuses(room, (tx) => {
    tx.append(event('e_1'));
    tx.applyLeases(change([other()], 4));
    tx.applyLeases(change([other({}, 4)], 9));
  });
  assert.deepEqual(allEvents(room.store), []);
  apply(room, [other()], 4);
  assert.equal(table(room).lastFence, 4);
});

// Past the store.

const inserted =
  (values: object, verb?: string) =>
  ({ raw }: Room) =>
    insert(raw, 'leases', { ...row(raw, 'leases', "id = 'l_b'"), ...values }, verb);
const sql =
  (text: string) =>
  ({ raw }: Room) =>
    raw.exec(text);
/** Gives l_d or l_b the row of a glob of l_a. */
const copiedGlob =
  (to: string, values: object = {}) =>
  ({ raw }: Room) =>
    insert(raw, 'lease_globs', {
      ...row(raw, 'lease_globs', "lease_id = 'l_a'"),
      lease_id: to,
      ...values,
    });

const RAW: [name: string, work: (room: Room) => unknown][] = [
  ['an unknown state', inserted({ id: 'l_d', fence: 4, state: 'paused' })],
  ['a change to an unknown state', sql("update leases set state = 'paused' where id = 'l_b'")],
  ['a new lease that is pending for nobody', inserted({ id: 'l_d', fence: 4, state: 'pending' })],
  ['a live lease that becomes pending for nobody', sql("update leases set state = 'pending'")],
  [
    'a pending lease that becomes live and stays reserved',
    sql("update leases set state = 'live' where id = 'l_c'"),
  ],
  ['a new lease with a fence in use', inserted({ id: 'l_d', fence: 3 })],
  ['a new lease with fence 0', inserted({ id: 'l_d', fence: 0 })],
  ['a new lease with a fraction as its fence', inserted({ id: 'l_d', fence: 4.5 })],
  ['a changed fence that is lower', sql("update leases set fence = 0 where id = 'l_b'")],
  ['a changed fence in use', sql("update leases set fence = 1 where id = 'l_b'")],
  [
    'UPDATE OR REPLACE with a fence in use',
    sql("update or replace leases set fence = 1 where id = 'l_b'"),
  ],
  ['INSERT OR REPLACE with the old fence', inserted({}, 'insert or replace')],
  ['INSERT OR REPLACE with the fence of another', inserted({ id: 'l_d' }, 'insert or replace')],
  ['a second live lease for a glob', copiedGlob('l_b')],
  ['a second live lease that calls its glob pending', copiedGlob('l_b', { state: 'pending' })],
  ['a glob of a lease that does not exist', copiedGlob('l_z')],
];
for (const [name, work] of RAW) {
  test(`the database refuses ${name}`, (t) => {
    const room = threeLeases(t);
    databaseRefuses(room, () => work(room));
  });
}

test('the database refuses to make a pending lease live while another has its glob', (t) => {
  const room = threeLeases(t);
  apply(room, [other(pending, 4, ['SRC/**'])], 4);
  const { reserved_for } = row(room.raw, 'leases', "id = 'l_d'");
  assert.equal(reserved_for, 'm_sam');
  const revive = "update leases set state = 'live', reserved_for = null where id = 'l_d'";
  databaseRefuses(room, (db) => db.exec(revive));
  // Without the other lease, the same statement is fine.
  apply(room, [], 4, ['l_a']);
  room.raw.exec(revive);
  assert.deepEqual(byFence(table(room)).at(-1), other({}, 4, ['SRC/**']));
});

test('the database counts fences that were written past the store', (t) => {
  const room = threeLeases(t);
  room.raw.exec("update leases set fence = 8 where id = 'l_b'");
  assert.equal(table(room).lastFence, 8);
  inserted({ id: 'l_d', fence: 9 })(room);
  assert.equal(table(room).lastFence, 9);
  room.raw.exec("delete from leases where id = 'l_d'");
  assert.equal(table(room).lastFence, 9);
  databaseRefuses(room, () => inserted({ id: 'l_d', fence: 9 })(room));
});
