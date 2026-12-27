/**
 * KC-110. Shared by the store's tests: a store in a folder of its own, a clock that only the test
 * moves, and a second connection that writes SQL past the store.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import type { TestContext } from 'node:test';

import {
  type Id,
  type KnownSession,
  type KnownSubagent,
  type Lease,
  type LeaseTable,
  type Member,
  type RoomEvent,
  type RoomSettings,
  SUGGESTED_SETTINGS,
  sealEvent,
  type Timestamp,
  type UnsealedEvent,
} from '@koalacode/core';

import { eventFits } from '../src/store/migrations.ts';
import { openStore, type Store, StoreError, type WriteTx } from '../src/store/store.ts';

// Synthetic data.

/** Seconds after the tests' first moment. */
export const at = (seconds: number): Timestamp =>
  new Date(Date.parse('2027-03-04T09:00:00.000Z') + seconds * 1000).toISOString();

export const SETTINGS: RoomSettings = {
  ...SUGGESTED_SETTINGS,
  roomName: 'Billabong',
  retention: { events: { keep: 'days', days: 30 }, content: { keep: 'until-deleted' } },
};

const member = (name: string, over: Partial<Member> = {}): Member => ({
  id: `m_${name}`,
  name,
  role: 'contributor',
  state: 'active',
  caps: { toolCallsPerDay: null, approvalsPerDay: null },
  joinedAt: at(-60),
  ...over,
});
export const SAM = member('sam', { role: 'owner' });
export const ANA = member('ana', { caps: { toolCallsPerDay: 200, approvalsPerDay: 0 } });
export const KIM = member('kim', { role: 'viewer', state: 'invited', joinedAt: null });

export const SESSIONS: KnownSession[] = [
  { sessionId: 's_1', client: 'claude-code', memberId: 'm_sam', ended: false },
  { sessionId: 's_2', client: 'codex', memberId: 'm_sam', ended: false },
  { sessionId: 's_3', client: 'codex', memberId: 'm_ana', ended: false },
];
export const SUBAGENTS: KnownSubagent[] = [
  { subagentId: 'a_1', sessionId: 's_1', parentSubagentId: null },
  { subagentId: 'a_2', sessionId: 's_1', parentSubagentId: 'a_1' },
  { subagentId: 'a_3', sessionId: 's_2', parentSubagentId: null },
];

export type NewEvent = Omit<UnsealedEvent<'lease.granted'>, 'ts'>;
export const event = (id: Id, over: Partial<NewEvent> = {}): NewEvent => ({
  event_id: id,
  actor_id: 'agent:codex:s_3',
  on_behalf_of: 'human:m_ana',
  causation_id: null,
  correlation_id: 'unknown',
  client: 'codex',
  model: 'unknown',
  channel: 'shared',
  kind: 'lease.granted',
  data: { leaseId: 'l_1', globs: ['src/ü/**', 'docs/🐨.md'], fence: 7, expiresAt: at(3600) },
  ...over,
});

export const lease = (
  id: Id,
  fence: number,
  globs: string[],
  over: Partial<Lease> = {},
): Lease => ({
  id,
  globs,
  state: 'live',
  holder: 'agent:claude-code:s_1',
  memberId: 'm_sam',
  reservedFor: null,
  fence,
  taskId: null,
  grantedAt: at(0),
  expiresAt: at(3600),
  ...over,
});
export const pending: Partial<Lease> = { state: 'pending', reservedFor: 'm_sam' };

/** Assembled from parts, because the repository scan exempts no file. */
export const roomToken = `${'kc'}_${'a1B2c3D4'.repeat(5)}`;

/** `event` as the store has to write it, for SQL that goes past the store. */
export function seal(over: object = {}, prevHash: string | null = null, ts = at(0)): RoomEvent {
  const sealed = sealEvent({ ...event('e_raw'), ts, ...over } as UnsealedEvent, prevHash);
  assert.ok(sealed.ok);
  return sealed.value;
}

// The store under test.

export type Row = Record<string, SQLOutputValue>;

export interface Room {
  folder: string;
  file: string;
  store: Store;
  /** What the store's clock says. Only the test moves it. */
  clock: { now: Date };
  /** A second connection to the same file, with `event_fits`. */
  raw: DatabaseSync;
  /** One more store on the same file. */
  open: () => Store;
}

/** A folder that is removed after the test, once everything in `closing` is closed. */
export function tempFolder(t: TestContext, closing: { close(): void }[] = []): string {
  const folder = mkdtempSync(join(tmpdir(), 'kc110-'));
  t.after(() => {
    for (const item of closing) item.close();
    rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}

export function opened(file: string, clock = () => new Date(at(0))): Store {
  const result = openStore({ file, clock });
  if (!result.ok) assert.fail(`did not open: ${result.code}`);
  return result.value;
}

export function connect(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.function('event_fits', { deterministic: true }, (body, prev) =>
    eventFits(String(body), prev === null ? null : String(prev)),
  );
  return db;
}

/** A new store, by default with a room, three members, three sessions and three sub-agents. */
export function newRoom(t: TestContext, seed: (tx: WriteTx) => void = seedRoom): Room {
  const closing: { close(): void }[] = [];
  const folder = tempFolder(t, closing);
  const file = join(folder, 'room.db');
  const clock = { now: new Date(at(0)) };
  const open = () => {
    const store = opened(file, () => clock.now);
    closing.push(store);
    return store;
  };
  const store = open();
  store.write(seed);
  const raw = connect(file);
  closing.push({ close: () => (raw.isOpen ? raw.close() : undefined) });
  return { folder, file, store, clock, raw, open };
}

export function seedRoom(tx: WriteTx): void {
  tx.createRoom({ id: 'r_1', settings: SETTINGS });
  for (const one of [SAM, ANA, KIM]) tx.addMember(one);
  for (const session of SESSIONS) tx.addSession(session);
  for (const subagent of SUBAGENTS) tx.addSubagent(subagent);
}

/** Everything the store can tell. */
export const contents = (store: Store) =>
  store.read((tx) => ({
    now: tx.now,
    room: tx.room(),
    members: tx.members(),
    sessions: tx.sessions(),
    subagents: tx.subagents(),
    events: tx.events({ after: null, limit: 1000 }),
    lastHash: tx.lastHash(),
    leases: tx.leaseTable(),
  }));

export const allEvents = (store: Store): RoomEvent[] =>
  store.read((tx) => tx.events({ after: null, limit: 1000 })) ?? assert.fail('no events');

export const byFence = ({ leases }: Pick<LeaseTable, 'leases'>): Lease[] =>
  [...leases].sort((a, b) => a.fence - b.fence);

// SQL.

/** Every row of every table, read past the store. */
export function dump(db: DatabaseSync): Record<string, string[]> {
  const tables = db
    .prepare("select name from sqlite_schema where type = 'table' and name not like 'sqlite_%'")
    .all();
  return Object.fromEntries(
    tables.map(({ name }) => [
      String(name),
      db
        .prepare(`select * from "${name}"`)
        .all()
        .map((row) => JSON.stringify(row))
        .sort(),
    ]),
  );
}

export const schema = (db: DatabaseSync): string[] =>
  db
    .prepare('select type, name, tbl_name, sql from sqlite_schema order by type, name')
    .all()
    .map((row) => JSON.stringify(row));

/** The only table whose name matches. The specification names just some of them. */
export function tableNamed(db: DatabaseSync, name: RegExp): string {
  const found = Object.keys(dump(db)).filter((table) => name.test(table));
  assert.equal(found.length, 1, `tables like ${name}: ${found.join(', ')}`);
  return String(found[0]);
}

export function row(db: DatabaseSync, table: string, where = '1'): Row {
  return (
    db.prepare(`select * from "${table}" where ${where}`).get() ??
    assert.fail(`${table} has no row where ${where}`)
  );
}

/** Inserts a copy of a row, so that a test only has to name the columns it changes. */
export function insert(db: DatabaseSync, table: string, values: Row, verb = 'insert'): void {
  const columns = db
    .prepare(`select name from pragma_table_xinfo('${table}') where hidden = 0`)
    .all()
    .map(({ name }) => String(name));
  for (const name of Object.keys(values)) assert.ok(columns.includes(name), `${table}.${name}`);
  const used = columns.filter((name) => name in values);
  db.prepare(
    `${verb} into "${table}" (${used.map((name) => `"${name}"`)}) values (${used.map(() => '?')})`,
  ).run(...used.map((name) => values[name] ?? null));
}

export const insertEvent = (db: DatabaseSync, body: RoomEvent | string, verb = 'insert') =>
  db
    .prepare(`${verb} into events (body) values (?)`)
    .run(typeof body === 'string' ? body : JSON.stringify(body));

// Refusals.

/** The StoreError that `work` throws. Leave the code out where the specification doesn't name one. */
export function storeError(work: () => unknown, code?: StoreError['code']): StoreError {
  let thrown: unknown;
  try {
    work();
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown instanceof StoreError, `not a StoreError: ${thrown}`);
  if (code !== undefined) assert.equal(thrown.code, code);
  return thrown;
}

/** The store refuses `work`, and the file holds what it held before. */
export function refuses(room: Room, work: (tx: WriteTx) => unknown, code?: StoreError['code']) {
  const before = dump(room.raw);
  storeError(() => room.store.write(work), code);
  assert.deepEqual(dump(room.raw), before);
}

/**
 * The database itself refuses `work`, because of a constraint or a trigger and not because of a typo.
 * `also` is for the few cases that SQLite reports in another way.
 */
export function databaseRefuses(
  { raw }: Pick<Room, 'raw'>,
  work: (db: DatabaseSync) => unknown,
  also?: RegExp,
) {
  const before = dump(raw);
  let thrown: unknown;
  try {
    work(raw);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown instanceof Error, 'the database allowed it');
  const { errcode } = thrown as Error & { errcode?: number };
  // The low byte is SQLITE_CONSTRAINT for every kind of constraint, and for RAISE in a trigger.
  if (!also?.test(thrown.message)) assert.equal((errcode ?? 0) & 0xff, 19, thrown.message);
  assert.deepEqual(dump(raw), before);
}
