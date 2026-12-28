/**
 * KC-110. The way to the database for one transaction, and the errors that come out of it.
 *
 * Reads and writes: the store's file, through the connection it is given.
 */
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';

const MESSAGES = {
  invariant: 'The store refused a change or a call that breaks one of its rules.',
  busy: 'Another process is writing to the store.',
  closed: 'The store is closed.',
  failed: 'The store could not be read or written.',
} as const;

/** Says nothing about the data or the query, so it is safe to log. */
export class StoreError extends Error {
  readonly code: keyof typeof MESSAGES;
  constructor(code: keyof typeof MESSAGES) {
    super(MESSAGES[code]);
    this.name = 'StoreError';
    this.code = code;
  }
}

/** SQLite's primary result code, or `null` when the error is not from SQLite. */
export function sqliteCode(error: unknown): number | null {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === 'number' ? code & 0xff : null;
}
export const SQLITE = { error: 1, busy: 5, corrupt: 11, constraint: 19, notADatabase: 26 } as const;

function storeErrorFrom(error: unknown): StoreError {
  const code = sqliteCode(error);
  if (code === SQLITE.busy) return new StoreError('busy');
  // Without a code, Node refused a value that SQLite can't hold, such as `undefined`.
  return new StoreError(code === SQLITE.constraint || code === null ? 'invariant' : 'failed');
}

/**
 * Useless after the transaction. After an error nothing more runs and nothing is committed, even when
 * the caller catches it: half a change may be written, and SQLite may have ended the transaction.
 */
export class Connection {
  readonly #db: DatabaseSync;
  readonly #statements: Map<string, StatementSync>;
  #ended = false;
  #failure: StoreError | null = null;

  constructor(db: DatabaseSync, statements: Map<string, StatementSync>) {
    this.#db = db;
    this.#statements = statements;
  }

  /** `Row` has to name the columns of the query. The tables are strict, so their types are certain. */
  get<Row>(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.#call(sql, (statement) => statement.get(...values)) as Row | undefined;
  }

  all<Row>(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.#call(sql, (statement) => statement.all(...values)) as Row[];
  }

  /** The number of rows changed, without those that triggers and references changed. */
  run(sql: string, ...values: SQLInputValue[]): number {
    return Number(this.#call(sql, (statement) => statement.run(...values)).changes);
  }

  /** For a change to one row, which has to exist. */
  runOne(sql: string, ...values: SQLInputValue[]): void {
    if (this.run(sql, ...values) !== 1) this.fail(new StoreError('invariant'));
  }

  /** For a change in several steps: whatever it throws ends the transaction, as an error here does. */
  whole<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      this.fail(error instanceof StoreError ? error : new StoreError('invariant'));
    }
  }

  fail(error: StoreError): never {
    this.#failure = error;
    throw error;
  }

  /** Undoes everything that was not committed. */
  end(): void {
    this.#ended = true;
    try {
      if (this.#db.isTransaction) this.#db.exec('rollback');
    } catch {
      // The error that led here says more. If the transaction is still open, the next one can't begin.
    }
  }

  #call<T>(sql: string, use: (statement: StatementSync) => T): T {
    if (this.#ended) throw new StoreError('invariant');
    if (this.#failure !== null) throw this.#failure;
    try {
      let statement = this.#statements.get(sql);
      if (statement === undefined) {
        statement = this.#db.prepare(sql);
        this.#statements.set(sql, statement);
      }
      return use(statement);
    } catch (error) {
      return this.fail(storeErrorFrom(error));
    }
  }
}
