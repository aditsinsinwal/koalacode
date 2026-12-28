/**
 * KC-110. KC-120. The room's store: one SQLite file that holds one room (D-110, D-121).
 *
 * Reads and writes: the file it is given, with its `-wal` and `-shm` files, and the clock it is given.
 */
import { chmodSync, closeSync, openSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';

import type { Timestamp } from '@koalacode/core';

import { Connection, SQLITE, StoreError, sqliteCode } from './connection.ts';
import { eventFits, MIGRATIONS } from './migrations.ts';
import { ENDED_LEASES_KEPT_MS, Reads, type ReadTx, Writes, type WriteTx } from './transactions.ts';

export { ENDED_LEASES_KEPT_MS, type ReadTx, StoreError, type WriteTx };

export interface Store {
  /** Everything `work` reads is from one moment. */
  read<T>(work: (tx: ReadTx) => T): T;
  /**
   * All or nothing. If `work` throws, nothing is written and its error comes out. It can't be
   * asynchronous, and it can't start another transaction.
   */
  write<T>(work: (tx: WriteTx) => T): T;
  /**
   * Moves the write-ahead log into the file and empties it. While something else reads the store, some or
   * all of it stays, and that is no error.
   */
  emptyLog(): void;
  /** Safe to call twice. */
  close(): void;
}

export interface OpenFailure {
  ok: false;
  /**
   * - `storeNewer`: a newer version of koalacode made the file.
   * - `storeDamaged`: it is not a store, or its log does not start or end where it should.
   * - `storeBusy`: another process has it locked.
   * - `storeUnavailable`: it can't be opened or made.
   */
  code: 'storeNewer' | 'storeDamaged' | 'storeBusy' | 'storeUnavailable';
}

const BUSY_TIMEOUT_MS = 500;
const LATEST = MIGRATIONS.length;

/** Makes the file if there is none, and brings an older one up to date. */
export function openStore(options: {
  file: string;
  clock: () => Date;
}): { ok: true; value: Store } | OpenFailure {
  let db: DatabaseSync | undefined;
  try {
    // An absolute path, because SQLite gives `:memory:` and `file:` a meaning of their own.
    const file = resolve(options.file);
    closeSync(openSync(file, 'a', 0o600));
    const problem = findProblem(file);
    if (problem !== null) return { ok: false, code: problem };
    restrictToUser(file);
    db = new DatabaseSync(file, { timeout: BUSY_TIMEOUT_MS, enableForeignKeyConstraints: true });
    // Without `fullfsync`, a power cut on macOS could undo a commit, and a fence could be given out twice.
    db.exec('pragma journal_mode = wal; pragma synchronous = full; pragma fullfsync = on');
    // Before the migrations, because they move text too.
    db.exec('pragma secure_delete = on');
    db.function('event_fits', { deterministic: true }, (body, prev) =>
      eventFits(String(body), prev === null ? null : String(prev)),
    );
    migrate(db);
    return { ok: true, value: new SqliteStore(db, options.clock) };
  } catch (error) {
    db?.close();
    return { ok: false, code: failureFrom(error) };
  }
}

function failureFrom(error: unknown): OpenFailure['code'] {
  switch (sqliteCode(error)) {
    case SQLITE.busy:
      return 'storeBusy';
    // An `error` is a table or column that is missing.
    case SQLITE.error:
    case SQLITE.corrupt:
    case SQLITE.notADatabase:
      return 'storeDamaged';
    default:
      return 'storeUnavailable';
  }
}

/**
 * Looks at the file before anything is written to it. The connection is read-only because closing any
 * other one can move the write-ahead log into the file.
 */
function findProblem(file: string): OpenFailure['code'] | null {
  // SQLite takes a file of one byte for an empty one, and would write over it.
  if (statSync(file).size === 1) return 'storeDamaged';
  const db = new DatabaseSync(file, { timeout: BUSY_TIMEOUT_MS, readOnly: true });
  try {
    db.exec('begin');
    const version = versionOf(db);
    if (version > LATEST) return 'storeNewer';
    // The first event follows the newest checkpoint. Version 7 brought those.
    const start =
      version < 7 ? 'null' : '(select cut_hash from checkpoints order by seq desc limit 1)';
    // A new file is empty. One with tables but no version belongs to another program.
    const sound =
      version === 0
        ? 'select not exists (select 1 from sqlite_schema) as yes'
        : `select count(*) as yes
           from head left join (select seq, hash, ts from events order by seq desc limit 1) as last
           where head.events = ifnull(last.seq, 0)
             and head.last_hash is last.hash and head.last_ts is last.ts
             and (select prev_hash from events order by seq limit 1) is ${start}`;
    return db.prepare(sound).get()?.['yes'] === 1 ? null : 'storeDamaged';
  } finally {
    db.close();
  }
}

const versionOf = (db: DatabaseSync): number =>
  Number(db.prepare('pragma user_version').get()?.['user_version']);

/** SQLite gives new `-wal` and `-shm` files the mode of the file itself. */
function restrictToUser(file: string): void {
  for (const path of [file, `${file}-wal`, `${file}-shm`]) {
    const mode = statSync(path, { throwIfNoEntry: false })?.mode ?? 0;
    if ((mode & 0o177) !== 0) chmodSync(path, 0o600);
  }
}

function migrate(db: DatabaseSync): void {
  for (const { number, sql } of MIGRATIONS) {
    if (versionOf(db) >= number) continue;
    db.exec('begin immediate');
    // Another process may have done it while this one waited.
    if (versionOf(db) < number) {
      db.exec(sql);
      // A pragma takes no parameters.
      db.exec(`pragma user_version = ${number}`);
    }
    db.exec('commit');
  }
}

class SqliteStore implements Store {
  readonly #db: DatabaseSync;
  readonly #clock: () => Date;
  readonly #statements = new Map<string, StatementSync>();
  #busy = false;

  constructor(db: DatabaseSync, clock: () => Date) {
    this.#db = db;
    this.#clock = clock;
  }

  read<T>(work: (tx: ReadTx) => T): T {
    return this.#transaction('begin', (db, now) => work(new Reads(db, now)));
  }

  write<T>(work: (tx: WriteTx) => T): T {
    return this.#transaction('begin immediate', (db, now) => work(new Writes(db, now)));
  }

  emptyLog(): void {
    if (!this.#db.isOpen) throw new StoreError('closed');
    if (this.#busy) throw new StoreError('invariant');
    new Connection(this.#db, this.#statements).get('pragma wal_checkpoint(truncate)');
  }

  close(): void {
    if (this.#busy) throw new StoreError('invariant');
    if (this.#db.isOpen) this.#db.close();
  }

  #transaction<T>(begin: string, work: (db: Connection, now: Timestamp) => T): T {
    if (!this.#db.isOpen) throw new StoreError('closed');
    if (this.#busy) throw new StoreError('invariant');
    this.#busy = true;
    const db = new Connection(this.#db, this.#statements);
    try {
      db.run(begin);
      const result = work(db, this.#now(db));
      if (isPromise(result)) throw new StoreError('invariant');
      db.run('commit');
      return result;
    } finally {
      db.end();
      this.#busy = false;
    }
  }

  /** Time never goes back, also when the clock does (D-104). */
  #now(db: Connection): Timestamp {
    // This read also fixes the moment that a read transaction sees.
    const last = db.get<{ ts: Timestamp | null }>('select last_ts as ts from head')?.ts ?? '';
    let now = '';
    try {
      now = this.#clock().toISOString();
    } catch {}
    // Outside the years 0 to 9999 the text is longer, and does not sort by time.
    if (now.length !== 24) throw new StoreError('failed');
    return now > last ? now : last;
  }
}

function isPromise(value: unknown): boolean {
  return typeof (value as { then?: unknown } | null | undefined)?.then === 'function';
}
