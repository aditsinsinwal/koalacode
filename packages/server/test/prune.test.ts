/** KC-120. What a prune deletes, what it keeps and what it records (D-121, 2 to 4, 6, 7, 9 and 10). */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type Approval,
  type ApprovalState,
  type RetentionSettings,
  type RoomEvent,
  type UnsealedEvent,
  verifyCheckpoint,
  verifyLog,
} from '@koalacode/core';

import { prune } from '../src/prune.ts';
import type { Store, WriteTx } from '../src/store/store.ts';
import { approval, deletion, hash, told } from './decide-helpers.ts';
import {
  ANA,
  at,
  dump,
  event,
  lease,
  newRoom,
  pending,
  type Room,
  SAM,
  seedRoom,
} from './helpers.ts';
import {
  addItems,
  appendAt,
  checkpointsOf,
  DAY,
  days,
  decisionAt,
  exported,
  FOREVER,
  goalAt,
  handoffAt,
  isSound,
  itemsOf,
  keep,
  logOf,
  nudgeAt,
  pruneAll,
  taskAt,
} from './prune-helpers.ts';

const idsOf = (store: Store) => logOf(store).map(({ event_id }) => event_id);
const kindsOf = (store: Store) => logOf(store).map(({ kind }) => kind);
/** The ids of the events that a client or a person caused. */
const older = (store: Store) => idsOf(store).filter((id) => /^e_\d+$/.test(id));

const moveTo = ({ clock }: Room, seconds: number) => {
  clock.now = new Date(at(seconds));
};

/** A prune that finds nothing to delete, and so writes nothing at all. */
function changesNothing(room: Room, hint?: string): void {
  const before = dump(room.raw);
  assert.deepEqual(
    room.store.write((tx) => prune(tx)),
    { more: false },
  );
  assert.deepEqual(dump(room.raw), before, hint);
}

// How old is too old.

test('an event stays for exactly the number of days, and goes a millisecond later', (t) => {
  const room = newRoom(t);
  keep(room.store, { events: days(30), content: FOREVER });
  appendAt(room, 0);
  moveTo(room, 30 * DAY);
  changesNothing(room);
  moveTo(room, 30 * DAY + 0.001);
  pruneAll(room.store);
  assert.deepEqual(kindsOf(room.store), ['retention.pruned']);
});

/** Each is as old as the moment 0, whatever else happened to it. */
const AGES: [name: string, add: (tx: WriteTx) => void][] = [
  ['a decision', ({ memory }) => memory.addDecision(decisionAt('d_1', 0))],
  ...(['open', 'in-progress', 'done', 'dropped'] as const).map(
    (state): [string, (tx: WriteTx) => void] => [
      `a task that is ${state}, from its last change`,
      ({ memory }) => {
        const task = taskAt('t_1', -50 * DAY);
        memory.addTask(task);
        memory.saveTask({ ...task, state, updatedAt: at(0) });
      },
    ],
  ),
  [
    'an open handoff, from when it was sent',
    ({ memory }) => memory.addHandoff(handoffAt('h_1', 0)),
  ],
  [
    'an accepted handoff, from when it was accepted',
    ({ memory }) => {
      memory.addHandoff(handoffAt('h_1', -50 * DAY));
      memory.acceptHandoff('h_1', at(0));
    },
  ],
  ['an unread nudge', ({ memory }) => memory.addNudge(nudgeAt('n_1', 0))],
  [
    'a nudge that was read later, from when it was written',
    ({ memory }) => {
      memory.addNudge(nudgeAt('n_1', 0));
      memory.readNudge('n_1', at(5 * DAY));
    },
  ],
];
for (const [name, add] of AGES) {
  test(`content stays for exactly the number of days, and goes a millisecond later: ${name}`, (t) => {
    const room = newRoom(t);
    keep(room.store, { events: FOREVER, content: days(7) });
    room.store.write(add);
    assert.equal(itemsOf(room.store).length, 1);
    moveTo(room, 7 * DAY);
    changesNothing(room);
    moveTo(room, 7 * DAY + 0.001);
    pruneAll(room.store);
    assert.deepEqual(itemsOf(room.store), []);
  });
}

const ITEMS = ['d_1', 't_1', 'h_1', 'n_1'];
const APART: [name: string, retention: RetentionSettings, events: string[], items: string[]][] = [
  ['only events have a number of days', { events: days(7), content: FOREVER }, [], ITEMS],
  ['only content has a number of days', { events: FOREVER, content: days(7) }, ['e_1'], []],
  ['content has more days', { events: days(7), content: days(90) }, [], ITEMS],
  ['events have more days', { events: days(90), content: days(7) }, ['e_1'], []],
  ['both have too few', { events: days(7), content: days(7) }, [], []],
];
for (const [name, retention, events, items] of APART) {
  test(`the two settings do not affect each other: ${name}`, (t) => {
    const room = newRoom(t);
    keep(room.store, retention);
    appendAt(room, 0);
    addItems(room.store, 0);
    moveTo(room, 20 * DAY);
    pruneAll(room.store);
    assert.deepEqual(older(room.store), events);
    assert.deepEqual(itemsOf(room.store), items);
  });
}

test('the current goal stays, however old it is', (t) => {
  const room = newRoom(t);
  const { store } = room;
  keep(store, { events: days(7), content: days(7) });
  store.write(({ memory }) => memory.saveGoal(goalAt(0)));
  moveTo(room, 5000 * DAY);
  changesNothing(room);
  addItems(store, 0);
  pruneAll(store);
  assert.deepEqual(itemsOf(store), ['goal']);
  const goal = store.read(({ memory }) => memory.goal());
  assert.deepEqual({ ...goal }, goalAt(0));
});

test('until-deleted deletes nothing, however old it is', (t) => {
  const room = newRoom(t);
  keep(room.store, { events: FOREVER, content: FOREVER });
  appendAt(room, 0);
  addItems(room.store, 0);
  moveTo(room, 5000 * DAY);
  changesNothing(room);
});

test('a changed setting counts at the next prune', (t) => {
  const room = newRoom(t);
  const { store } = room;
  keep(store, { events: days(90), content: FOREVER });
  appendAt(room, 0);
  addItems(store, 0);
  moveTo(room, 20 * DAY);
  changesNothing(room);
  keep(store, { events: days(7), content: FOREVER });
  pruneAll(store);
  assert.deepEqual([older(store), itemsOf(store)], [[], ITEMS]);
  keep(store, { events: FOREVER, content: days(7) });
  pruneAll(store);
  assert.deepEqual(itemsOf(store), []);
});

test("age is measured by the store's time, also when the clock went back", (t) => {
  const room = newRoom(t);
  keep(room.store, { events: days(30), content: days(30) });
  addItems(room.store, 0);
  appendAt(room, 0, 31 * DAY);
  moveTo(room, 0);
  pruneAll(room.store);
  assert.deepEqual([older(room.store), itemsOf(room.store)], [['e_2'], []]);
});

test('only what is older goes, and the newer items and events stay', (t) => {
  const room = newRoom(t);
  const { store } = room;
  keep(store, { events: days(7), content: days(7) });
  addItems(store, 0);
  store.write(({ memory }) => {
    memory.addDecision(decisionAt('d_2', 9 * DAY));
    memory.addTask(taskAt('t_2', 9 * DAY));
    memory.addHandoff(handoffAt('h_2', 9 * DAY));
    memory.addNudge(nudgeAt('n_2', 9 * DAY));
  });
  appendAt(room, 0, DAY, 9 * DAY, 9 * DAY);
  const [, , ...kept] = logOf(store);
  moveTo(room, 10 * DAY);
  pruneAll(store);
  assert.deepEqual(itemsOf(store), ['d_2', 't_2', 'h_2', 'n_2']);
  assert.deepEqual(logOf(store).slice(0, 2), kept);
  assert.equal(logOf(store).length, 3);
});

// Checkpoints, and the event that says how much went.

test('a checkpoint names the last event deleted, how many went and why, and is signed', (t) => {
  const room = newRoom(t);
  const { store } = room;
  const retention = { events: days(30), content: days(90) };
  keep(store, retention);
  appendAt(room, 0, 1, 2, 5 * DAY);
  const [, , last] = logOf(store);
  moveTo(room, 31 * DAY);
  pruneAll(store);

  const [checkpoint = assert.fail('no checkpoint'), ...more] = checkpointsOf(store);
  assert.deepEqual(more, []);
  const { id, signature, ...rest } = checkpoint;
  assert.deepEqual(rest, {
    ...{ cutEventId: 'e_3', cutHash: last?.hash, eventsDeleted: 3 },
    ...{ retention, ts: at(31 * DAY) },
  });
  assert.match(id, /^[\w-]+$/);
  assert.match(signature, /^[\w-]{86}$/);
  const key = store.read((tx) => tx.checkpointKey());
  assert.ok(key !== null && verifyCheckpoint(checkpoint, key));
  assert.equal(logOf(store)[0]?.prev_hash, checkpoint.cutHash);
});

const COUNTS: [name: string, events: boolean, items: boolean][] = [
  ['only events', true, false],
  ['only content', false, true],
  ['both', true, true],
];
for (const [name, withEvents, withItems] of COUNTS) {
  test(`one event of the system says how much went: ${name}`, (t) => {
    const room = newRoom(t);
    const { store } = room;
    keep(store, { events: days(7), content: days(7) });
    if (withEvents) appendAt(room, 0, 1);
    if (withItems) addItems(store, 0);
    moveTo(room, 8 * DAY);
    pruneAll(store);

    const checkpoints = checkpointsOf(store);
    assert.equal(checkpoints.length, withEvents ? 1 : 0);
    const [pruned = assert.fail('no event'), ...more] = logOf(store);
    assert.deepEqual(more, []);
    assert.deepEqual(told(pruned), {
      ...{ actor_id: 'system', on_behalf_of: 'human:m_sam', causation_id: null },
      ...{ correlation_id: 'unknown', client: 'server', model: 'unknown', channel: 'shared' },
      ...{ ts: at(8 * DAY), kind: 'retention.pruned' },
      data: {
        checkpointId: checkpoints[0]?.id ?? null,
        eventsDeleted: withEvents ? 2 : 0,
        itemsDeleted: withItems ? 4 : 0,
      },
    });
  });
}

test('the key is made with the first checkpoint and stays the same', (t) => {
  const room = newRoom(t);
  const { store } = room;
  const key = () => store.read((tx) => tx.checkpointKey());
  keep(store, { events: days(7), content: days(7) });
  addItems(store, 0);
  moveTo(room, 8 * DAY);
  pruneAll(store);
  assert.deepEqual([key(), checkpointsOf(store)], [null, []], 'only content went');

  moveTo(room, 16 * DAY);
  pruneAll(store);
  const first = key() ?? assert.fail('no key');
  assert.equal(Buffer.from(first, 'base64url').toString('base64url'), first);
  assert.equal(Buffer.from(first, 'base64url').length, 32);
  moveTo(room, 24 * DAY);
  pruneAll(store);
  assert.equal(checkpointsOf(store).length, 2);
  assert.equal(key(), first);
  assert.equal(
    room.open().read((tx) => tx.checkpointKey()),
    first,
  );
});

test('the event is on behalf of the first owner who is active', (t) => {
  const zoe = { ...SAM, id: 'm_zoe', name: 'zoe' };
  const max = { ...SAM, id: 'm_max', name: 'max' };
  const room = newRoom(t, (tx) => {
    seedRoom(tx);
    tx.addMember(zoe);
    tx.addMember(max);
    tx.saveMember({ ...SAM, state: 'forgotten' });
  });
  keep(room.store, { events: days(7), content: FOREVER });
  appendAt(room, 0);
  moveTo(room, 8 * DAY);
  pruneAll(room.store);
  assert.deepEqual(
    logOf(room.store).map(({ on_behalf_of }) => on_behalf_of),
    ['human:m_zoe'],
  );
});

test('when nothing is due, nothing is written', (t) => {
  const room = newRoom(t);
  keep(room.store, { events: days(7), content: days(7) });
  changesNothing(room, 'an empty log');
  appendAt(room, 0);
  addItems(room.store, 0);
  changesNothing(room, 'nothing is old');
  moveTo(room, 8 * DAY);
  pruneAll(room.store);
  changesNothing(room, 'everything old has just gone');
});

test('a store without a room has nothing to prune', (t) => {
  changesNothing(newRoom(t, () => {}));
});

// The chain.

test('the log still checks out after one prune, after several, and when every older event went', (t) => {
  const room = newRoom(t);
  const { store } = room;
  keep(store, { events: days(7), content: FOREVER });
  appendAt(room, 0, DAY, 2 * DAY, 3 * DAY, 4 * DAY);
  const steps: [now: number, left: string[]][] = [
    [7.5 * DAY, ['e_2', 'e_3', 'e_4', 'e_5']],
    [9.5 * DAY, ['e_4', 'e_5']],
    [100 * DAY, []],
  ];
  for (const [index, [now, left]] of steps.entries()) {
    moveTo(room, now);
    pruneAll(store);
    assert.deepEqual(older(store), left);
    assert.equal(checkpointsOf(store).length, index + 1);
    isSound(store);
  }
  assert.deepEqual(kindsOf(store), ['retention.pruned']);
  store.write((tx) => tx.append(event('e_6')));
  isSound(store);
});

test('a change to what is left of the log is noticed', (t) => {
  const room = newRoom(t);
  keep(room.store, { events: days(7), content: FOREVER });
  appendAt(room, 0, DAY, 2 * DAY);
  for (const now of [7.5 * DAY, 8.5 * DAY]) {
    moveTo(room, now);
    pruneAll(room.store);
  }
  const log = exported(room.store);
  const [first = assert.fail(), second = assert.fail()] = log.checkpoints;
  const other = newRoom(t);
  keep(other.store, { events: days(7), content: FOREVER });
  appendAt(other, 0);
  moveTo(other, 8 * DAY);
  pruneAll(other.store);
  const [kept = assert.fail(), ...rest] = log.events;
  const brokenAt = (index: number) => ({ ok: false, code: 'checkpointInvalid', index });
  const chainBroken = (problem: string) => ({
    ...{ ok: false, code: 'chainBroken', index: 0, eventId: kept.event_id, problem },
  });
  const cases: [name: string, over: Partial<typeof log>, answer: object][] = [
    [
      'a changed checkpoint',
      { checkpoints: [first, { ...second, eventsDeleted: 9 }] },
      brokenAt(1),
    ],
    [
      'a changed event',
      { events: [{ ...kept, client: 'cli' } as RoomEvent, ...rest] },
      chainBroken('hash'),
    ],
    ['a missing newest checkpoint', { checkpoints: [first] }, chainBroken('prev-hash')],
    ['the key of another room', { publicKey: exported(other.store).publicKey }, brokenAt(0)],
  ];
  assert.equal(verifyLog(log).ok, true);
  for (const [name, over, answer] of cases) {
    assert.deepEqual(verifyLog({ ...log, ...over }), answer, name);
  }
});

// In parts.

test('at most `limit` events go in one transaction, each time with a checkpoint and an event', (t) => {
  const room = newRoom(t);
  const { store } = room;
  keep(store, { events: days(7), content: days(7) });
  addItems(store, 0);
  appendAt(room, 0, 1, 2, 3, 4, 5, 6);
  const before = logOf(store);
  moveTo(room, 8 * DAY);
  const answers = [1, 2, 3].map(() => store.write((tx) => prune(tx, 3)).more);
  assert.deepEqual(answers, [true, true, false]);
  const checkpoints = checkpointsOf(store);
  const cuts = checkpoints.map(({ cutEventId, cutHash }) => [cutEventId, cutHash]);
  assert.deepEqual(
    cuts,
    [2, 5, 6].map((index) => [before[index]?.event_id, before[index]?.hash]),
  );
  // All content goes with the first.
  const counts: [events: number, items: number][] = [
    [3, 4],
    [3, 0],
    [1, 0],
  ];
  assert.deepEqual(
    logOf(store).map(({ data }) => data),
    counts.map(([eventsDeleted, itemsDeleted], index) => ({
      ...{ checkpointId: checkpoints[index]?.id, eventsDeleted, itemsDeleted },
    })),
  );
  isSound(store);
});

test('when exactly `limit` events are due, there is no more to do', (t) => {
  const room = newRoom(t);
  keep(room.store, { events: days(7), content: FOREVER });
  appendAt(room, 0, 1, 2);
  moveTo(room, 8 * DAY);
  assert.equal(pruneAll(room.store, 3), 1);
  assert.equal(checkpointsOf(room.store).length, 1);
});

// What belongs to the activity.

const stateOf = (store: Store): Record<string, ApprovalState> =>
  store.read((tx) =>
    Object.fromEntries(tx.approvals().map(({ approval: { id, state } }) => [id, state])),
  );

/** One approval in each state, all asked for and over at `seconds`. */
function addApprovals(store: Store, name: string, seconds: number, usable: Partial<Approval>) {
  const times = { requestedAt: at(seconds), expiresAt: at(seconds + 60) };
  store.write((tx) => {
    for (const state of ['denied', 'expired', 'pending', 'approved'] as const) {
      const over = state === 'denied' || state === 'expired' ? {} : usable;
      const decidedAt = state === 'denied' ? at(seconds + 1) : null;
      const decision = { decidedAt, decidedBy: decidedAt === null ? null : 'human:m_sam' } as const;
      const each = { ...times, ...decision, ...over, state };
      tx.addApproval(approval(`p_${name}_${state}`, ANA, deletion(), each));
    }
    const used = approval(`p_${name}_used`, ANA, deletion(), times);
    tx.addApproval(used);
    tx.saveApproval({ ...used, state: 'used' }, 'c_1', hash('d'));
  });
}

test('approvals that are over and old go with the events, and those that can be used stay', (t) => {
  const room = newRoom(t);
  const { store } = room;
  keep(store, { events: days(7), content: FOREVER });
  appendAt(room, 0);
  const usable = { expiresAt: at(20 * DAY + 60) };
  addApprovals(store, 'old', 0, usable);
  addApprovals(store, 'new', 19 * DAY, usable);
  moveTo(room, 20 * DAY);
  pruneAll(store);
  assert.deepEqual(stateOf(store), {
    ...{ p_old_pending: 'pending', p_old_approved: 'approved' },
    ...{ p_new_denied: 'denied', p_new_expired: 'expired', p_new_used: 'used' },
    ...{ p_new_pending: 'pending', p_new_approved: 'approved' },
  });
});

test('a prune first ends an approval that ran out, and then deletes it', (t) => {
  const room = newRoom(t);
  const { store } = room;
  keep(store, { events: days(7), content: FOREVER });
  const times = { requestedAt: at(0), expiresAt: at(60) };
  store.write((tx) =>
    tx.addApproval(approval('p_1', ANA, deletion(), { ...times, state: 'pending' })),
  );
  moveTo(room, 20 * DAY);
  pruneAll(store);
  assert.deepEqual(stateOf(store), {});
  assert.deepEqual(kindsOf(store), ['approval.expired']);
});

const decided = (event_id: string, callId: string) =>
  ({
    ...event(event_id),
    kind: 'tool.decided',
    data: {
      ...{ callId, callHash: hash('a'), toolName: 'Tool', action: 'read', paths: null },
      ...{ outsideRepo: false, destructive: null, decision: 'allow', code: null },
      ...{ leaseIds: [], approvalId: null },
    },
  }) as unknown as Omit<UnsealedEvent, 'ts'>;

/** At this moment: a decided and counted call, and an event that a client reported. */
function addActivity(room: Room, seconds: number, name: string): void {
  moveTo(room, seconds);
  room.store.write((tx) => {
    tx.append(decided(`e_call_${name}`, `c_${name}`));
    tx.countCall({ memberId: 'm_ana', callId: `c_${name}`, callHash: hash('a') });
    tx.append(event(`e_sent_${name}`));
    tx.addReported({
      ...{ sessionId: 's_3', clientEventId: `ce_${name}`, eventId: `e_sent_${name}` },
    });
  });
}
/** What is left of it in the three tables that only help the server. */
const activityOf = ({ raw }: Room) =>
  ['call_id from counted_calls', 'call_id from newest_calls', 'client_event_id from reported'].map(
    (what) =>
      raw
        .prepare(`select ${what} order by 1`)
        .all()
        .flatMap((row) => Object.values(row)),
  );

test('counted calls, newest decisions and reported ids go with the events', (t) => {
  const room = newRoom(t);
  const { store } = room;
  keep(store, { events: days(7), content: FOREVER });
  addActivity(room, 0, 'old');
  addActivity(room, 19 * DAY, 'new');
  moveTo(room, 20 * DAY);
  pruneAll(store);
  assert.deepEqual(activityOf(room), [['c_new'], ['c_new'], ['ce_new']]);
  store.read((tx) => {
    assert.equal(tx.reportedAs('s_3', 'ce_old'), null);
    assert.equal(tx.reportedAs('s_3', 'ce_new'), 'e_sent_new');
    assert.equal(tx.decidedCall('m_ana', 'c_old'), null);
    assert.equal(tx.decidedCall('m_ana', 'c_new')?.event_id, 'e_call_new');
  });
});

test('a counted call stays until its whole UTC day is too old', (t) => {
  const room = newRoom(t);
  keep(room.store, { events: days(7), content: FOREVER });
  // The tests start at 09:00, and the limit is day 13 at that time.
  const midnight = 13 * DAY - 9 * 3_600;
  addActivity(room, midnight - 1, 'before');
  addActivity(room, midnight, 'after');
  moveTo(room, 20 * DAY);
  pruneAll(room.store);
  assert.deepEqual(activityOf(room), [['c_after'], [], []]);
});

test('in parts, no reported id or newest decision goes before its event', (t) => {
  const room = newRoom(t);
  keep(room.store, { events: days(7), content: FOREVER });
  addActivity(room, 0, 'a');
  addActivity(room, 1, 'b');
  moveTo(room, 20 * DAY);
  room.store.write((tx) => prune(tx, 2));
  assert.deepEqual(activityOf(room).slice(1), [['c_b'], ['ce_b']]);
  pruneAll(room.store, 2);
  assert.deepEqual(activityOf(room), [[], [], []]);
});

test('retention settings that can not be read delete nothing', (t) => {
  const wrongDays = [null, false, true, [], [7], '7', 0, -1, 0.5, 3_651, 1e300, undefined];
  const wrong: unknown[] = [
    ...wrongDays.map((count) => ({ keep: 'days', days: count })),
    ...[undefined, null, {}, 7, { keep: 'weeks', days: 7 }, { keep: 'until-deleted', days: 7 }],
  ];
  const room = newRoom(t);
  const { store } = room;
  keep(store, { events: days(7), content: days(7) });
  addItems(store, 0);
  appendAt(room, 0, 1);
  addActivity(room, 2, 'old');
  addApprovals(store, 'old', 3, { expiresAt: at(DAY) });
  moveTo(room, 400 * DAY);
  const damaged: unknown[] = wrong.flatMap((one) => [
    { events: one, content: days(7) },
    { events: days(7), content: one },
  ]);
  for (const retention of [...damaged, undefined, null, []]) {
    keep(store, retention as RetentionSettings);
    const before = dump(room.raw);
    assert.throws(() => store.write((tx) => prune(tx)), JSON.stringify(retention));
    assert.deepEqual(dump(room.raw), before, JSON.stringify(retention));
  }
  keep(store, { events: days(7), content: days(7) });
  pruneAll(store);
  assert.deepEqual([itemsOf(store), activityOf(room)], [[], [[], [], []]]);
});

test('the activity stays when only content has a number of days', (t) => {
  const room = newRoom(t);
  keep(room.store, { events: FOREVER, content: days(7) });
  addActivity(room, 0, 'old');
  addApprovals(room.store, 'old', 0, { expiresAt: at(30 * DAY) });
  addItems(room.store, 0);
  moveTo(room, 20 * DAY);
  const [activity, approvals] = [activityOf(room), stateOf(room.store)];
  pruneAll(room.store);
  assert.deepEqual(itemsOf(room.store), []);
  assert.deepEqual([activityOf(room), stateOf(room.store)], [activity, approvals]);
});

test("today's calls and approvals still count for the caps", (t) => {
  const room = newRoom(t);
  const { store } = room;
  keep(store, { events: days(1), content: days(1) });
  addActivity(room, 0, 'old');
  addActivity(room, 5 * DAY, 'today');
  addApprovals(store, 'today', 5 * DAY, {});
  moveTo(room, 5 * DAY + 120);
  const counts = () => store.read((tx) => [tx.callsToday('m_ana'), tx.approvalsToday('m_ana')]);
  assert.deepEqual(counts(), [1, 5]);
  pruneAll(store);
  assert.deepEqual(older(store), []);
  assert.deepEqual(counts(), [1, 5]);
});

/** Ends one lease at each of these days. */
function endLeases(room: Room, ...ends: number[]): void {
  for (const [index, day] of ends.entries()) {
    moveTo(room, day * DAY);
    const [id, fence] = [`l_${day}`, index + 1];
    const each = lease(id, fence, [`src/${day}/**`]);
    room.store.write((tx) => tx.applyLeases({ changed: [each], ended: [], lastFence: fence }));
    room.store.write((tx) => tx.applyLeases({ changed: [], ended: [id], lastFence: fence }));
  }
}
const endedOf = (store: Store) => store.read((tx) => tx.endedLeases()).map(({ id }) => id);

for (const [name, events, now, left] of [
  ['after 7 days when events stay longer', 30, 8.5, ['l_2', 'l_6']],
  ['with the events when those stay for less', 3, 8, ['l_6']],
] as const) {
  test(`ended leases go ${name}`, (t) => {
    const room = newRoom(t);
    keep(room.store, { events: days(events), content: days(1) });
    endLeases(room, 1, 2, 6);
    // Something else is due too, so that this is not about whether ended leases alone are enough.
    addItems(room.store, 0);
    moveTo(room, now * DAY);
    pruneAll(room.store);
    assert.deepEqual(endedOf(room.store), left);
  });
}

test('members, sessions, sub-agents, tokens, invites and current leases stay', (t) => {
  const room = newRoom(t);
  const { store } = room;
  keep(store, { events: days(1), content: days(1) });
  store.write((tx) => {
    tx.addToken({ hash: 'a'.repeat(64), memberId: 'm_ana', expiresAt: at(DAY) });
    tx.addInvite({ hash: 'b'.repeat(64), memberId: 'm_kim', expiresAt: at(DAY) });
    tx.endSession('s_2');
    const until = { expiresAt: at(90 * DAY) };
    const changed = [
      lease('l_1', 1, ['a'], until),
      lease('l_2', 2, ['b'], { ...until, ...pending }),
    ];
    tx.applyLeases({ changed, ended: [], lastFence: 2 });
  });
  appendAt(room, 0);
  addItems(store, 0);
  const names = ['room', 'members', 'sessions', 'subagents', 'tokens', 'invites'];
  const kept = () => {
    const all = dump(room.raw);
    return [...names, 'leases', 'lease_globs'].map((name) => [name, all[name]]);
  };
  const before = kept();
  moveTo(room, 60 * DAY);
  pruneAll(store);
  assert.deepEqual([older(store), itemsOf(store)], [[], []]);
  assert.deepEqual(kept(), before);
});
