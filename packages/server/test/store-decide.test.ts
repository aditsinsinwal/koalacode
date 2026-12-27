/** KC-112. KC-113. Migration 3: channels, approvals, counted calls and reported events. Migration 4: the newest call. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { APPROVAL_STATES, type ApprovalSubject } from '@koalacode/core';

import { MIGRATIONS } from '../src/store/migrations.ts';
import { approval, deletion, edit, hash } from './decide-helpers.ts';
import {
  ANA,
  allEvents,
  at,
  connect,
  databaseRefuses,
  dump,
  event,
  insert,
  insertEvent,
  newRoom,
  opened,
  refuses,
  row,
  SAM,
  SETTINGS,
  seal,
  storeError,
  tempFolder,
} from './helpers.ts';

test('a store of version 2 keeps its data, and its sessions are shared', (t) => {
  const file = join(tempFolder(t), 'old.db');
  const old = connect(file);
  for (const { sql } of MIGRATIONS.slice(0, 2)) old.exec(sql);
  old.exec('pragma user_version = 2');
  insert(old, 'room', { only_row: 1, id: 'r_1', settings: JSON.stringify(SETTINGS) });
  for (const { id, name, role, state, joinedAt: joined_at } of [SAM, ANA]) {
    insert(old, 'members', { id, name, role, state, joined_at });
  }
  insert(old, 'sessions', { id: 's_1', client: 'codex', member_id: 'm_ana', ended: 0 });
  insert(old, 'sessions', { id: 's_2', client: 'codex', member_id: 'm_ana', ended: 1 });
  insert(old, 'subagents', { id: 'a_1', session_id: 's_1', parent_id: null });
  const token = { hash: 'a'.repeat(64), member_id: 'm_ana', created_at: at(0), expires_at: null };
  insert(old, 'tokens', { ...token, revoked_at: null });
  const first = seal();
  insertEvent(old, first);
  insertEvent(old, seal({ event_id: 'e_2' }, first.hash));
  const before = dump(old);
  old.close();

  const store = opened(file);
  t.after(() => store.close());
  const read = store.read((tx) => ({
    channels: [tx.channelOf('s_1'), tx.channelOf('s_2')],
    sessions: [...tx.sessions().values()].map(({ sessionId, ended }) => [sessionId, ended]),
    approvals: tx.approvals(),
    room: tx.room(),
  }));
  assert.deepEqual(read, {
    channels: ['shared', 'shared'],
    sessions: [
      ['s_1', false],
      ['s_2', true],
    ],
    approvals: [],
    room: { id: 'r_1', settings: SETTINGS },
  });
  assert.deepEqual(
    allEvents(store).map(({ event_id }) => event_id),
    ['e_raw', 'e_2'],
  );
  const now = connect(file);
  const { sessions: _, ...rest } = before;
  const after = dump(now);
  for (const [table, rows] of Object.entries(rest)) assert.deepEqual(after[table], rows, table);
  assert.equal(now.prepare('pragma user_version').get()?.['user_version'], MIGRATIONS.length);
  now.close();
  // It can go on.
  const added = store.write((tx) => tx.append(event('e_3')));
  assert.equal(added.prev_hash, allEvents(store)[1]?.hash);
});

test('a session is shared unless it is made private', (t) => {
  const room = newRoom(t);
  const session = { client: 'codex', memberId: 'm_ana', ended: false } as const;
  room.store.write((tx) => {
    tx.addSession({ ...session, sessionId: 's_a' });
    tx.addSession({ ...session, sessionId: 's_b' }, 'shared');
    tx.addSession({ ...session, sessionId: 's_c' }, 'private');
    tx.endSession('s_c');
  });
  const channels = room.open().read((tx) => ['s_a', 's_b', 's_c'].map((id) => tx.channelOf(id)));
  assert.deepEqual(channels, ['shared', 'shared', 'private']);
  refuses(room, (tx) => tx.addSession({ ...session, sessionId: 's_d' }, 'secret' as 'private'));
  databaseRefuses(room, (db) => db.exec("update sessions set channel = 'x' where id = 's_a'"));
});

const SUBJECTS: ApprovalSubject[] = [
  deletion(),
  deletion(['src/ü.ts', 'docs/🐨.md']),
  edit('.github/ci.yml'),
  { actionClass: 'lease-break', leaseId: 'l_1' },
  { actionClass: 'role-change', memberId: 'm_ana', role: 'operator' },
];

test('an approval comes back as it was stored', (t) => {
  const room = newRoom(t);
  const decided = {
    decidedBy: 'human:m_sam',
    decidedAt: at(5),
    soleHumanSelfApproval: true,
  } as const;
  const requestedBy = 'subagent:codex:a_1';
  const all = SUBJECTS.map((subject, i) =>
    approval(`p_${i}`, ANA, subject, { requestedBy, ...(i % 2 ? decided : { state: 'pending' }) }),
  );
  room.store.write((tx) => {
    for (const each of all) tx.addApproval(each);
  });
  const stored = () => {
    const records = room.open().read((tx) => tx.approvals());
    return records.toSorted((a, b) => (a.approval.id < b.approval.id ? -1 : 1));
  };
  assert.deepEqual(
    stored(),
    all.map((each) => ({ approval: each, usedBy: null })),
  );

  const used = { ...approval('p_1', ANA, SUBJECTS[1] ?? deletion(), { requestedBy }), ...decided };
  const approved = { ...approval('p_0', ANA, deletion(), { requestedBy }), ...decided };
  room.store.write((tx) => {
    tx.saveApproval(approved, null);
    tx.saveApproval({ ...used, state: 'used' }, 'call_1');
  });
  assert.deepEqual(stored().slice(0, 2), [
    { approval: approved, usedBy: null },
    { approval: { ...used, state: 'used' }, usedBy: 'call_1' },
  ]);
  refuses(room, (tx) => tx.addApproval(approval('p_2', ANA, deletion())), 'invariant');
  refuses(room, (tx) => tx.saveApproval(approval('p_none', ANA, deletion()), null), 'invariant');
  refuses(
    room,
    (tx) => tx.addApproval(approval('p_new', { id: 'm_none' }, deletion())),
    'invariant',
  );
});

test('an approval that was used, denied or expired never changes again', (t) => {
  const room = newRoom(t);
  const usedBy = (state: string) => (state === 'used' ? 'call_1' : null);
  const over = ['used', 'denied', 'expired'] as const;
  for (const state of over) {
    const one = approval(`p_${state}`, ANA, deletion());
    room.store.write((tx) => {
      tx.addApproval(one);
      tx.saveApproval({ ...one, state }, usedBy(state));
    });
    for (const next of APPROVAL_STATES.filter((other) => other !== state)) {
      refuses(room, (tx) => tx.saveApproval({ ...one, state: next }, usedBy(next)), 'invariant');
    }
  }
  const used = approval('p_used', ANA, deletion(), { state: 'used' });
  refuses(room, (tx) => tx.saveApproval(used, 'call_2'), 'invariant');
  // Also when the error is caught.
  storeError(() =>
    room.store.write((tx) => {
      storeError(() => tx.saveApproval({ ...used, state: 'approved' }, null));
    }),
  );
  databaseRefuses(room, (db) => db.exec("update approvals set state = 'approved'"));
});

test('a call is counted once for each member and hash, and a client event once for each session', (t) => {
  const room = newRoom(t);
  const { raw, store } = room;
  store.write((tx) => tx.append(event('e_1')));
  const call = { member_id: 'm_ana', call_id: 'c_1', call_hash: hash('a'), day: '2027-03-04' };
  insert(raw, 'counted_calls', call);
  const other = [{ member_id: 'm_sam' }, { call_id: 'c_2' }, { call_hash: hash('b') }];
  for (const change of other) insert(raw, 'counted_calls', { ...call, ...change });
  databaseRefuses(room, (db) => insert(db, 'counted_calls', { ...call, day: '2027-03-05' }));
  // No names and no paths (D-112, 5).
  const columns = (table: string) => Object.keys(row(raw, table)).sort();
  assert.deepEqual(columns('counted_calls'), ['call_hash', 'call_id', 'day', 'member_id']);

  const reported = { session_id: 's_1', client_event_id: 'ce_1', event_id: 'e_1' };
  insert(raw, 'reported', reported);
  insert(raw, 'reported', { ...reported, session_id: 's_2' });
  databaseRefuses(room, (db) => insert(db, 'reported', reported));
  assert.deepEqual(columns('reported'), ['client_event_id', 'event_id', 'session_id']);
});

test('a used approval names the call that used it, with its hash', (t) => {
  const room = newRoom(t);
  const one = approval('p_1', ANA, deletion());
  room.store.write((tx) => tx.addApproval(one));
  refuses(room, (tx) => tx.saveApproval({ ...one, state: 'used' }, null), 'invariant');
  refuses(room, (tx) => tx.saveApproval(one, 'call_1', hash('a')), 'invariant');
  refuses(room, (tx) => tx.saveApproval(one, null, hash('a')), 'invariant');
  room.store.write((tx) => tx.saveApproval({ ...one, state: 'used' }, 'call_1', hash('a')));
  const used = { approval: { ...one, state: 'used' }, usedBy: 'call_1', usedCallHash: hash('a') };
  assert.deepEqual(
    room.open().read((tx) => tx.approvals()),
    [used],
  );
});

test('an unknown session is private, and an approval is always for a person', (t) => {
  const room = newRoom(t);
  assert.equal(
    room.store.read((tx) => tx.channelOf('s_none')),
    'private',
  );
  for (const onBehalfOf of ['system', 'agent:m_ana'] as unknown as 'human:x'[]) {
    const one = approval('p_1', ANA, deletion(), { onBehalfOf });
    refuses(room, (tx) => tx.addApproval(one), 'invariant');
  }
});

test('a store of version 3 finds the newest decision of each call', (t) => {
  const file = join(tempFolder(t), 'old.db');
  const old = connect(file);
  for (const { sql } of MIGRATIONS.slice(0, 3)) old.exec(sql);
  old.exec('pragma user_version = 3');
  for (const { id, name, role, state, joinedAt: joined_at } of [SAM, ANA]) {
    insert(old, 'members', { id, name, role, state, joined_at });
  }
  let last: string | null = null;
  const decided = (event_id: string, person: string, callId: string, kind = 'tool.decided') => {
    const by = { actor_id: `human:${person}`, on_behalf_of: `human:${person}` };
    const sealed = seal(
      { event_id, ...by, kind, data: { callId } } as Parameters<typeof seal>[0],
      last,
    );
    last = sealed.hash;
    insertEvent(old, sealed);
  };
  decided('e_1', 'm_ana', 'c_1');
  decided('e_2', 'm_ana', 'c_1');
  decided('e_3', 'm_sam', 'c_1');
  decided('e_4', 'm_ana', 'c_1', 'tool.completed');
  old.close();

  const store = opened(file);
  t.after(() => store.close());
  const newest = store.read((tx) =>
    [
      tx.decidedCall('m_ana', 'c_1'),
      tx.decidedCall('m_sam', 'c_1'),
      tx.decidedCall('m_sam', 'c_2'),
    ].map((found) => found?.event_id),
  );
  assert.deepEqual(newest, ['e_2', 'e_3', undefined]);
});
