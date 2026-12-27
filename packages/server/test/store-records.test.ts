/** KC-110. The room, its members, sessions and sub-agents. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { KnownSession, KnownSubagent, Member, RoomSettings } from '@koalacode/core';

import type { WriteTx } from '../src/store/store.ts';
import {
  ANA,
  contents,
  databaseRefuses,
  insert,
  KIM,
  newRoom,
  type Room,
  refuses,
  row,
  SAM,
  SESSIONS,
  SETTINGS,
  SUBAGENTS,
  seedRoom,
  tableNamed,
} from './helpers.ts';

test('a new store is empty', (t) => {
  const { events, leases, now: _now, ...rest } = contents(newRoom(t, () => {}).store);
  assert.deepEqual(rest, {
    room: null,
    members: [],
    sessions: new Map(),
    subagents: new Map(),
    lastHash: null,
  });
  assert.deepEqual(events, []);
  assert.deepEqual([leases.leases, leases.lastFence, leases.names], [[], 0, new Map()]);
});

test('the room, members, sessions and sub-agents come back as they were added', (t) => {
  const { store } = newRoom(t);
  const { room, members, sessions, subagents } = contents(store);
  assert.deepEqual(room, { id: 'r_1', settings: SETTINGS });
  // In the order they were added, which is neither by id nor by name.
  assert.deepEqual(members, [SAM, ANA, KIM]);
  assert.deepEqual(sessions, new Map(SESSIONS.map((one) => [one.sessionId, one])));
  assert.deepEqual(subagents, new Map(SUBAGENTS.map((one) => [one.subagentId, one])));
  store.read((tx) => {
    assert.deepEqual(tx.member('m_ana'), ANA);
    assert.equal(tx.member('m_zoe'), null);
    assert.equal(tx.member('sam'), null);
  });
});

test('settings can be changed, and a room is made only once', (t) => {
  const room = newRoom(t);
  const settings: RoomSettings = { ...SETTINGS, roomName: 'Gum tree 🐨', protectedPaths: [] };
  room.store.write((tx) => tx.saveSettings(settings));
  assert.deepEqual(contents(room.store).room, { id: 'r_1', settings });
  for (const id of ['r_1', 'r_2']) {
    refuses(room, (tx) => tx.createRoom({ id, settings: SETTINGS }), 'invariant');
  }
});

test('a member can be changed, and keeps their place', (t) => {
  const { store } = newRoom(t);
  const changed: Member = {
    ...SAM,
    name: 'forgotten-1',
    role: 'operator',
    state: 'forgotten',
    caps: { toolCallsPerDay: 5, approvalsPerDay: null },
    joinedAt: null,
  };
  store.write((tx) => tx.saveMember(changed));
  assert.deepEqual(contents(store).members, [changed, ANA, KIM]);
  assert.equal(contents(store).leases.names.get('m_sam'), 'forgotten-1');
  // The name is free again.
  store.write((tx) => tx.saveMember({ ...KIM, name: 'sam' }));
  assert.deepEqual(contents(store).members, [changed, ANA, { ...KIM, name: 'sam' }]);
});

test('a session can be ended, and the others go on', (t) => {
  const { store } = newRoom(t);
  store.write((tx) => tx.endSession('s_2'));
  const ended = SESSIONS.map((one) => ({ ...one, ended: one.sessionId === 's_2' }));
  assert.deepEqual(contents(store).sessions, new Map(ended.map((one) => [one.sessionId, one])));
});

const zoe = (over: object = {}): Member => ({ ...ANA, id: 'm_zoe', name: 'zoe', ...over });
const session = (over: object = {}): KnownSession => ({
  sessionId: 's_9',
  client: 'codex',
  memberId: 'm_ana',
  ended: false,
  ...over,
});
const subagent = (over: object = {}): KnownSubagent => ({
  subagentId: 'a_9',
  sessionId: 's_1',
  parentSubagentId: null,
  ...over,
});

test('the rows below are right but for what they name', (t) => {
  newRoom(t).store.write((tx) => {
    tx.addMember(zoe());
    tx.addSession(session());
    tx.addSubagent(subagent());
    tx.addSubagent(subagent({ subagentId: 'a_10', parentSubagentId: 'a_9' }));
  });
});

const REFUSED: [name: string, work: (tx: WriteTx) => void][] = [
  ['a member with an unknown role', (tx) => tx.addMember(zoe({ role: 'king' }))],
  ['a member with an unknown state', (tx) => tx.addMember(zoe({ state: 'asleep' }))],
  ['a member with the id of another', (tx) => tx.addMember(zoe({ id: 'm_ana' }))],
  ['a member with the name of another', (tx) => tx.addMember(zoe({ name: 'ana' }))],
  ['a change to an unknown role', (tx) => tx.saveMember({ ...ANA, role: 'king' as 'owner' })],
  ['a change to an unknown state', (tx) => tx.saveMember({ ...ANA, state: 'x' as 'active' })],
  ['a change to the name of another', (tx) => tx.saveMember({ ...ANA, name: 'sam' })],
  ['a session of an unknown client', (tx) => tx.addSession(session({ client: 'cli' }))],
  ['a session of an unknown member', (tx) => tx.addSession(session({ memberId: 'm_zoe' }))],
  ['a session with the id of another', (tx) => tx.addSession(session({ sessionId: 's_1' }))],
  ['a sub-agent of an unknown session', (tx) => tx.addSubagent(subagent({ sessionId: 's_8' }))],
  ['a sub-agent with the id of another', (tx) => tx.addSubagent(subagent({ subagentId: 'a_1' }))],
  [
    'a sub-agent with an unknown parent',
    (tx) => tx.addSubagent(subagent({ parentSubagentId: 'a_8' })),
  ],
  [
    'a sub-agent with a parent in another session',
    (tx) => tx.addSubagent(subagent({ parentSubagentId: 'a_3' })),
  ],
];
for (const [name, work] of REFUSED) {
  test(`the store refuses ${name}`, (t) => {
    const room = newRoom(t);
    refuses(room, work, 'invariant');
    assert.deepEqual(contents(room.store).members, [SAM, ANA, KIM]);
  });
}

// The specification gives no code for these two. Doing nothing in silence would hide a bug.
test('a change to a member or session that does not exist is refused', (t) => {
  const room = newRoom(t);
  refuses(room, (tx) => tx.saveMember(zoe()));
  refuses(room, (tx) => tx.endSession('s_9'));
});

test('settings without a room are refused', (t) => {
  refuses(
    newRoom(t, () => {}),
    (tx) => tx.saveSettings(SETTINGS),
  );
});

// Past the store. Table names are looked up, because the specification doesn't give them.

const TABLES = {
  room: /^rooms?$/,
  members: /^members?$/,
  sessions: /^sessions?$/,
  subagents: /^sub_?agents?$/,
};
type Kind = keyof typeof TABLES;

/** The column that holds `value` in the first row, whatever its name is. */
function columnWith({ raw }: Room, table: string, value: string): string {
  const found = Object.entries(row(raw, table)).find(([, stored]) => stored === value);
  return found?.[0] ?? assert.fail(`${table} has no column with ${value}`);
}

/** Copies the first row of a table and replaces values by what the first row holds. */
const copied =
  (kind: Kind, replace: Record<string, string>) =>
  (room: Room): void => {
    const table = tableNamed(room.raw, TABLES[kind]);
    const values = { ...row(room.raw, table) };
    for (const [from, to] of Object.entries(replace)) values[columnWith(room, table, from)] = to;
    // Where the order of the members is a column, it must not be what refuses the row.
    for (const [name, value] of Object.entries(values)) {
      if (typeof value === 'number' && /^(seq|position|ordinal|added)$/.test(name)) {
        values[name] = 1000;
      }
    }
    insert(room.raw, table, values);
  };

test('the database takes a copied row with a new id', (t) => {
  const room = newRoom(t);
  copied('members', { m_sam: 'm_zoe', sam: 'zoe' })(room);
  copied('sessions', { s_1: 's_9' })(room);
  copied('subagents', { a_1: 'a_9' })(room);
  assert.equal(contents(room.store).members.length, 4);
});

const RAW: [name: string, work: (room: Room) => void][] = [
  ['an unknown role', copied('members', { m_sam: 'm_zoe', sam: 'zoe', owner: 'king' })],
  ['an unknown member state', copied('members', { m_sam: 'm_zoe', sam: 'zoe', active: 'x' })],
  ['two members with one name', copied('members', { m_sam: 'm_zoe' })],
  ['a session of an unknown client', copied('sessions', { s_1: 's_9', 'claude-code': 'cli' })],
  ['a session of an unknown member', copied('sessions', { s_1: 's_9', m_sam: 'm_zoe' })],
  ['a sub-agent of an unknown session', copied('subagents', { a_1: 'a_9', s_1: 's_9' })],
];
for (const [name, work] of RAW) {
  test(`the database refuses ${name}`, (t) => {
    const room = newRoom(t);
    databaseRefuses(room, () => work(room));
  });
}

test('the database refuses a second room, whatever its row number is', (t) => {
  const room = newRoom(t);
  const table = tableNamed(room.raw, TABLES.room);
  const first = row(room.raw, table);
  const id = columnWith(room, table, 'r_1');
  const isNumber = (name: string) => typeof first[name] === 'number';
  const renumbered = Object.entries(first).map(([name, value]) => [
    name,
    isNumber(name) ? 2 : value,
  ]);
  const unnumbered = Object.entries(first).filter(([name]) => !isNumber(name));
  for (const values of [first, Object.fromEntries(renumbered), Object.fromEntries(unnumbered)]) {
    databaseRefuses(room, (db) => insert(db, table, { ...values, [id]: 'r_2' }));
  }
});

test('the database refuses a parent in another session, also as a change', (t) => {
  const room = newRoom(t);
  const table = tableNamed(room.raw, TABLES.subagents);
  const id = columnWith(room, table, 'a_1');
  const child = row(room.raw, table, `"${id}" = 'a_2'`);
  const parent = Object.keys(child).find((name) => child[name] === 'a_1') ?? assert.fail();
  databaseRefuses(room, (db) => insert(db, table, { ...child, [id]: 'a_9', [parent]: 'a_3' }));
  databaseRefuses(room, (db) =>
    db.exec(`update "${table}" set "${parent}" = 'a_3' where "${id}" = 'a_2'`),
  );
});

test('the database refuses to delete a member who has a session or an event', (t) => {
  const room = newRoom(t);
  const table = tableNamed(room.raw, TABLES.members);
  const id = columnWith(room, table, 'm_sam');
  databaseRefuses(room, (db) => db.exec(`delete from "${table}" where "${id}" = 'm_sam'`));
});

test('every table is strict and every reference holds', (t) => {
  const { raw } = newRoom(t, seedRoom);
  const loose = raw
    .prepare(
      `select name from pragma_table_list
       where schema = 'main' and type = 'table' and strict = 0 and name not like 'sqlite_%'`,
    )
    .all();
  assert.deepEqual(loose, []);
  assert.deepEqual(raw.prepare('pragma foreign_key_check').all(), []);
});
