/** KC-120. The database's own rules for deleting events, opening a pruned store, and migration 7 (D-121, 3, 5 and 8). */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { type TestContext, test } from 'node:test';

import type { Checkpoint } from '@koalacode/core';

import { MIGRATIONS } from '../src/store/migrations.ts';
import { openStore } from '../src/store/store.ts';
import {
  at,
  connect,
  contents,
  databaseRefuses,
  dump,
  event,
  insert,
  newRoom,
  opened,
  type Room,
  type Row,
  row,
  SETTINGS,
  seal,
  tableNamed,
  tempFolder,
} from './helpers.ts';
import {
  appendAt,
  checkpointsOf,
  DAY,
  days,
  FOREVER,
  isSound,
  keep,
  logOf,
  pruneAll,
} from './prune-helpers.ts';

const TABLE = /^checkpoints$/;

/**
 * Eight events, a day apart. Two prunes deleted e_1 and e_2, then e_3 to e_5. Now e_6 is due as well. So
 * no two of the numbers in the next checkpoint are the same: it is the third, for one event, up to
 * number 6.
 */
function prunedRoom(t: TestContext): Room {
  const room = newRoom(t);
  keep(room.store, { events: days(30), content: FOREVER });
  appendAt(room, ...Array.from({ length: 8 }, (_, day) => day * DAY));
  for (const day of [31.5, 34.5]) {
    room.clock.now = new Date(at(day * DAY));
    pruneAll(room.store);
  }
  assert.deepEqual(
    checkpointsOf(room.store).map(({ eventsDeleted }) => eventsDeleted),
    [2, 3],
  );
  room.clock.now = new Date(at(35.5 * DAY));
  return room;
}

/** The row with this checkpoint, without the columns that are generated. */
function rowOf(db: DatabaseSync, id: string): Row {
  const table = tableNamed(db, TABLE);
  const found = db
    .prepare(`select * from "${table}"`)
    .all()
    .find((one) => JSON.stringify(one).includes(id));
  const columns = db
    .prepare(`select name from pragma_table_xinfo('${table}') where hidden = 0`)
    .all()
    .map(({ name }) => String(name));
  assert.ok(found, 'the checkpoint is in the table');
  return Object.fromEntries(Object.entries(found).filter(([name]) => columns.includes(name)));
}

interface Next {
  checkpoint: Checkpoint;
  row: Row;
}
/** What the next prune would write, taken from a copy of the file. */
function nextOf(room: Room): Next {
  const file = join(room.folder, 'copy.db');
  room.raw.exec(`vacuum into '${file}'`);
  const store = opened(file, () => room.clock.now);
  pruneAll(store);
  const checkpoint = checkpointsOf(store).at(-1) ?? assert.fail('no checkpoint');
  store.close();
  const db = connect(file);
  const found = rowOf(db, checkpoint.id);
  db.close();
  assert.deepEqual([checkpoint.cutEventId, checkpoint.eventsDeleted], ['e_6', 1]);
  return { checkpoint, row: found };
}

/** The same row with other values, whether they have columns of their own or are in one text. */
function forged({ checkpoint, row }: Next, over: Partial<Checkpoint>): Row {
  const names = Object.keys(over) as (keyof Checkpoint)[];
  const changed = Object.entries(row).map(([column, value]): [string, Row[string]] => {
    if (typeof value === 'string' && value.startsWith('{') && value.includes(checkpoint.cutHash)) {
      return [column, JSON.stringify({ ...JSON.parse(value), ...over })];
    }
    const name = names.find((each) => checkpoint[each] === value);
    return [column, name === undefined ? value : (over[name] as Row[string])];
  });
  const result = Object.fromEntries(changed) as Row;
  assert.notDeepEqual(result, { ...row }, 'something is different');
  return result;
}

const addRow = (db: DatabaseSync, values: Row, verb?: string) =>
  insert(db, tableNamed(db, TABLE), values, verb);
const drop = (db: DatabaseSync, where: string) => db.exec(`delete from events where ${where}`);

// Deleting events.

test('events can be deleted up to the newest checkpoint, and not past it', (t) => {
  const room = prunedRoom(t);
  const next = nextOf(room);
  databaseRefuses(room, (db) => drop(db, "event_id = 'e_6'"));
  addRow(room.raw, next.row);
  databaseRefuses(room, (db) => drop(db, "event_id = 'e_7'"));
  databaseRefuses(room, (db) => drop(db, "event_id in ('e_6', 'e_7')"));
  databaseRefuses(room, (db) => drop(db, '1'));
  drop(room.raw, "event_id = 'e_6'");
  assert.deepEqual(checkpointsOf(room.store).at(-1), next.checkpoint);
  isSound(room.store);
});

test('without any checkpoint, no event can be deleted', (t) => {
  const room = newRoom(t);
  appendAt(room, 0, 1);
  databaseRefuses(room, (db) => drop(db, "event_id = 'e_1'"));
  databaseRefuses(room, (db) => drop(db, '1'));
});

const FORGED: [name: string, over: (room: Room, next: Next) => Partial<Checkpoint>][] = [
  ['names an unknown event', () => ({ cutEventId: 'e_none' })],
  ['names an event that is gone', () => ({ cutEventId: 'e_5' })],
  [
    'names the event of the checkpoint before it, with its hash',
    ({ store }) => {
      const { cutEventId, cutHash } = checkpointsOf(store).at(-1) ?? assert.fail();
      return { cutEventId, cutHash };
    },
  ],
  ['names another event than its hash', () => ({ cutEventId: 'e_7' })],
  [
    'has the hash of another event',
    ({ store }) => ({ cutHash: logOf(store)[1]?.hash ?? assert.fail() }),
  ],
  ['has a hash that no event has', () => ({ cutHash: `sha256:${'a'.repeat(64)}` })],
  ['counts one event more', () => ({ eventsDeleted: 2 })],
  ['counts one event less', () => ({ eventsDeleted: 0 })],
  ['counts less than nothing', () => ({ eventsDeleted: -1 })],
  [
    'is right for a later event but for the count',
    ({ store }) => ({ cutEventId: 'e_7', cutHash: logOf(store)[1]?.hash ?? assert.fail() }),
  ],
  ['has the id of another', ({ store }) => ({ id: checkpointsOf(store)[0]?.id ?? assert.fail() })],
];
for (const [name, over] of FORGED) {
  test(`the database refuses a checkpoint that ${name}`, (t) => {
    const room = prunedRoom(t);
    const next = nextOf(room);
    const values = forged(next, over(room, next));
    databaseRefuses(room, (db) => addRow(db, values));
    databaseRefuses(room, (db) => addRow(db, values, 'insert or replace'));
  });
}

test('a checkpoint never changes and is never deleted', (t) => {
  const room = prunedRoom(t);
  const table = tableNamed(room.raw, TABLE);
  const [first = assert.fail()] = checkpointsOf(room.store);
  const values = rowOf(room.raw, first.id);
  for (const [column, value] of Object.entries(values)) {
    const change = typeof value === 'number' ? `"${column}" + 100` : `"${column}" || 'x'`;
    databaseRefuses(room, (db) => db.exec(`update "${table}" set "${column}" = ${change}`));
    databaseRefuses(room, (db) => db.exec(`update "${table}" set "${column}" = "${column}"`));
  }
  databaseRefuses(room, (db) => db.exec(`delete from "${table}"`));
  const [column] =
    Object.entries(values).find(([, value]) => String(value).includes(first.id)) ?? [];
  databaseRefuses(room, (db) =>
    db.exec(`delete from "${table}" where "${column}" like '%${first.id}%'`),
  );
  databaseRefuses(room, (db) => addRow(db, values, 'insert or replace'));
});

// Going on.

test('checkpoints come back oldest first, also when the file is opened again', (t) => {
  const room = prunedRoom(t);
  const before = checkpointsOf(room.store);
  assert.deepEqual(
    before.map(({ cutEventId, ts }) => [cutEventId, ts]),
    [
      ['e_2', at(31.5 * DAY)],
      ['e_5', at(34.5 * DAY)],
    ],
  );
  assert.deepEqual(checkpointsOf(room.open()), before);
});

test('a store that was never pruned has no checkpoint and no key', (t) => {
  const { store } = newRoom(t);
  assert.deepEqual(checkpointsOf(store), []);
  assert.equal(
    store.read((tx) => tx.checkpointKey()),
    null,
  );
});

for (const [name, day, left] of [
  ['some events are left', 35.5, 2],
  ['everything older is gone', 100, 0],
] as const) {
  test(`new events go on with the numbers and the chain when ${name}`, (t) => {
    const room = prunedRoom(t);
    const { store, raw } = room;
    room.clock.now = new Date(at(day * DAY));
    pruneAll(store);
    const last = logOf(store).at(-1);
    const before = Number(raw.prepare('select max(seq) as seq from events').get()?.['seq']);
    // Eight events, and one for each prune.
    assert.equal(before, 11);
    const added = store.write((tx) => tx.append(event('e_9')));
    assert.equal(added.prev_hash, last?.hash);
    assert.equal(row(raw, 'events', "event_id = 'e_9'")['seq'], before + 1);
    assert.equal(logOf(store).filter(({ event_id }) => /^e_[678]$/.test(event_id)).length, left);
    isSound(store);

    store.close();
    const again = room.open();
    assert.deepEqual(contents(again).events, logOf(again));
    assert.equal(logOf(again).at(-1)?.hash, added.hash);
    assert.equal(again.write((tx) => tx.append(event('e_10'))).prev_hash, added.hash);
    isSound(again);
  });
}

// Damage.

/** Changes tables with every trigger out of the way, and puts the triggers back. */
function tamper({ raw }: Room, sql: string): void {
  const triggers = raw.prepare("select name, sql from sqlite_schema where type = 'trigger'").all();
  raw.exec('pragma foreign_keys = off');
  for (const { name } of triggers) raw.exec(`drop trigger "${name}"`);
  assert.notEqual(raw.prepare(sql).run().changes, 0, 'something is different');
  for (const trigger of triggers) raw.exec(String(trigger['sql']));
}
const reopened = ({ file }: Room) => {
  const result = openStore({ file, clock: () => new Date(at(40 * DAY)) });
  if (!result.ok) return result.code;
  result.value.close();
  return 'ok';
};

/** The condition for the row of the newest checkpoint. */
function newest({ store, raw }: Room): string {
  const { id } = checkpointsOf(store).at(-1) ?? assert.fail();
  const found = Object.entries(rowOf(raw, id)).find(([, value]) => String(value).includes(id));
  return `"${found?.[0]}" like '%${id}%'`;
}

const DAMAGE: [name: string, sql: (room: Room) => string][] = [
  ['the first event that was kept is gone', () => "delete from events where event_id = 'e_6'"],
  ['the newest checkpoint is gone', (room) => `delete from checkpoints where ${newest(room)}`],
  ['every checkpoint is gone', () => 'delete from checkpoints'],
  [
    'the newest checkpoint has another hash',
    (room) => {
      const { id, cutHash } = checkpointsOf(room.store).at(-1) ?? assert.fail();
      const values = Object.entries(rowOf(room.raw, id));
      const [column] = values.find(([, value]) => String(value).includes(cutHash)) ?? [];
      const other = `sha256:${'a'.repeat(64)}`;
      return `update checkpoints set "${column}" = replace("${column}", '${cutHash}', '${other}')
              where ${newest(room)}`;
    },
  ],
];
for (const [name, sql] of DAMAGE) {
  test(`a pruned file is damaged when ${name}`, (t) => {
    const room = prunedRoom(t);
    assert.equal(reopened(room), 'ok');
    tamper(room, sql(room));
    assert.equal(reopened(room), 'storeDamaged');
  });
}

test('a file that was never pruned is damaged when its first event is gone', (t) => {
  const room = newRoom(t);
  appendAt(room, 0, 1, 2);
  tamper(room, "delete from events where event_id = 'e_1'");
  assert.equal(reopened(room), 'storeDamaged');
});

test('a checkpoint whose events are still there is damage', (t) => {
  const room = prunedRoom(t);
  addRow(room.raw, nextOf(room).row);
  assert.equal(reopened(room), 'storeDamaged');
});

// Migration 7. The rows below are written as version 6 had them, so later code can't change them.

const by = { created_by: 'human:m_ana', on_behalf_of: 'human:m_ana', created_at: at(0) };
const decision = { ...by, title: 'Use UTC', text: 'Why.', supersedes: null };
const task = {
  ...by,
  title: 'A task',
  text: '',
  state: 'open',
  assignee_id: 'm_ana',
  branch: null,
};
const handoff = {
  ...{ ...by, to_member_id: 'm_sam', to_client: 'codex', channel: 'private', state: 'open' },
  ...{ drafted_by: 'agent', done: 'a', remaining: 'b', open_questions: 'c', task_id: 't_1' },
  ...{ branch: 'topic', commit_hash: 'abc1234', worktree: 'den', lease_ids: '["l_1"]' },
  accepted_at: null,
};
const nudge = { ...by, to_member_id: 'm_sam', channel: 'shared', text: 'Hello.', read_at: null };
const accepted = { state: 'accepted', accepted_at: at(5) };

function versionSix(t: TestContext): string {
  const file = join(tempFolder(t), 'old.db');
  const db = connect(file);
  for (const { sql } of MIGRATIONS.slice(0, 6)) db.exec(sql);
  db.exec('pragma user_version = 6');
  const add = (table: string, values: Record<string, SQLInputValue>) =>
    insert(db, table, values as Row);
  add('room', { only_row: 1, id: 'r_1', settings: JSON.stringify(SETTINGS) });
  for (const [name, role] of [
    ['sam', 'owner'],
    ['ana', 'contributor'],
  ] as const) {
    add('members', { id: `m_${name}`, name, role, state: 'active', joined_at: at(0) });
    add('sessions', { id: `s_${name}`, client: 'codex', member_id: `m_${name}`, ended: 0 });
  }
  add('subagents', { id: 'a_1', session_id: 's_ana', parent_id: null });
  let last: string | null = null;
  for (const [index, id] of ['e_1', 'e_2', 'e_3'].entries()) {
    const over: object = index === 1 ? { kind: 'tool.decided', data: { callId: 'c_1' } } : {};
    const sealed = seal({ event_id: id, ...over }, last, at(index));
    add('events', { body: JSON.stringify(sealed) });
    last = sealed.hash;
  }
  add('keys', { name: 'hash_salt', value: 'x'.repeat(43) });
  add('tokens', { hash: 'a'.repeat(64), member_id: 'm_ana', created_at: at(0) });
  add('reported', { session_id: 's_ana', client_event_id: 'ce_1', event_id: 'e_1' });
  const call = { member_id: 'm_ana', call_id: 'c_1', call_hash: 'x', day: at(0).slice(0, 10) };
  add('counted_calls', call);
  add('ended_leases', { lease: '{"id":"l_0"}', ended_at: at(0) });
  add('goal', { only_row: 1, ...by, text: 'Ship it.' });
  // The numbers are not those that a copy in another order would give.
  add('decisions', { seq: 3, id: 'd_1', ...decision });
  add('decisions', { seq: 7, id: 'd_2', ...decision, supersedes: 'd_1' });
  add('tasks', { seq: 4, id: 't_1', ...task, globs: '["src/**"]', updated_at: at(3) });
  add('handoffs', { seq: 2, id: 'h_1', ...handoff });
  add('handoffs', { seq: 9, id: 'h_2', ...handoff, ...accepted, task_id: null });
  add('nudges', { seq: 5, id: 'n_1', ...nudge });
  add('nudges', { seq: 6, id: 'n_2', ...nudge, read_at: at(4) });
  db.close();
  return file;
}

/** The file after it was opened, and what was in it before. */
function migrated(t: TestContext) {
  const file = versionSix(t);
  const old = connect(file);
  const before = { rows: dump(old), references: referencesOf(old) };
  old.close();
  opened(file).close();
  const raw = connect(file);
  t.after(() => raw.close());
  return { raw, before };
}

/** `table.column table.column` for every reference. */
const referencesOf = (db: DatabaseSync): string[] =>
  Object.keys(dump(db))
    .flatMap((table) =>
      db
        .prepare(`select "from", "table", "to" from pragma_foreign_key_list('${table}')`)
        .all()
        .map((one) => `${table}.${one['from']} ${one['table']}.${one['to']}`),
    )
    .sort();

test('a file of version 6 keeps every row, and has no checkpoint yet', (t) => {
  const { raw, before } = migrated(t);
  const { [tableNamed(raw, TABLE)]: checkpoints, ...rows } = dump(raw);
  assert.deepEqual(checkpoints, []);
  assert.deepEqual(rows, before.rows);
  assert.deepEqual(raw.prepare('pragma foreign_key_check').all(), []);
});

test('only the two references to items that can be gone are dropped', (t) => {
  const { raw, before } = migrated(t);
  const after = referencesOf(raw);
  assert.deepEqual(
    before.references.filter((one) => !after.includes(one)),
    ['decisions.supersedes decisions.id', 'handoffs.task_id tasks.id'],
  );
  assert.deepEqual(
    after.filter((one) => !before.references.includes(one)),
    [],
  );
});

test('an item of a file of version 6 may now name one that is gone', (t) => {
  const { raw } = migrated(t);
  raw.exec("delete from decisions where id = 'd_1'; delete from tasks where id = 't_1'");
  assert.equal(row(raw, 'decisions', "id = 'd_2'")['supersedes'], 'd_1');
  assert.equal(row(raw, 'handoffs', "id = 'h_1'")['task_id'], 't_1');
});

const RULES: [name: string, work: (db: DatabaseSync) => void][] = [
  ...["text = 'z'", "title = 'z'", 'supersedes = null'].map(
    (change): [string, (db: DatabaseSync) => void] => [
      `a decision with ${change}`,
      (db) => db.exec(`update decisions set ${change} where id = 'd_2'`),
    ],
  ),
  ...[
    "done = 'z'",
    "remaining = 'z'",
    'task_id = null',
    "channel = 'shared'",
    "lease_ids = '[]'",
  ].map((change): [string, (db: DatabaseSync) => void] => [
    `a handoff with ${change}`,
    (db) => db.exec(`update handoffs set ${change} where id = 'h_1'`),
  ]),
  [
    'a handoff that is accepted twice',
    (db) => db.exec(`update handoffs set accepted_at = '${at(9)}' where id = 'h_2'`),
  ],
  [
    'a handoff that is open again',
    (db) => db.exec("update handoffs set state = 'open', accepted_at = null where id = 'h_2'"),
  ],
  ["a nudge with text = 'z'", (db) => db.exec("update nudges set text = 'z'")],
  ['two decisions with one id', (db) => insert(db, 'decisions', { ...decision, id: 'd_1' })],
  [
    'a decision of nobody',
    (db) => insert(db, 'decisions', { ...decision, id: 'd_9', on_behalf_of: 'human:m_none' }),
  ],
  [
    'a decision of an agent alone',
    (db) => insert(db, 'decisions', { ...decision, id: 'd_9', on_behalf_of: 'agent:m_ana' }),
  ],
  ['two handoffs with one id', (db) => insert(db, 'handoffs', { ...handoff, id: 'h_1' })],
  [
    'a handoff to nobody',
    (db) => insert(db, 'handoffs', { ...handoff, id: 'h_9', to_member_id: 'm_none' }),
  ],
  [
    'an accepted handoff without a time',
    (db) => insert(db, 'handoffs', { ...handoff, id: 'h_9', state: 'accepted' }),
  ],
  ...(['state', 'channel', 'to_client', 'drafted_by', 'lease_ids'] as const).map(
    (column): [string, (db: DatabaseSync) => void] => [
      `a handoff with an unknown ${column}`,
      (db) => insert(db, 'handoffs', { ...handoff, id: 'h_9', [column]: 'x' }),
    ],
  ),
];
test('a file of version 6 keeps its other rules', async (t) => {
  const room = migrated(t);
  insert(room.raw, 'decisions', { ...decision, id: 'd_3' });
  insert(room.raw, 'handoffs', { ...handoff, id: 'h_3' });
  for (const [name, work] of RULES) {
    await t.test(`it refuses ${name}`, () => databaseRefuses(room, work));
  }
});
