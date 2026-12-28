/**
 * KC-120. Deletes what is too old, and signs a checkpoint for the events that go (D-121).
 *
 * Reads and writes: the store's file, through a `Connection`, and random bytes for the room's key. The
 * private key never leaves this file, except into the store.
 */
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
} from 'node:crypto';

import {
  type Checkpoint,
  checkpointText,
  type Id,
  type RetentionSettings,
  type Timestamp,
} from '@koalacode/core';

import { type Connection, StoreError } from './connection.ts';

interface CheckpointRow extends Omit<Checkpoint, 'retention'> {
  retention: string;
}

/** Oldest first. */
export const readCheckpoints = (db: Connection): Checkpoint[] =>
  db
    .all<CheckpointRow>(
      `select id, cut_event_id as cutEventId, cut_hash as cutHash, events_deleted as eventsDeleted,
         retention, ts, signature
       from checkpoints order by seq`,
    )
    .map((row) => ({ ...row, retention: JSON.parse(row.retention) as RetentionSettings }));

/** The public key, base64url. `null` before the first checkpoint. */
export const readCheckpointKey = (db: Connection): string | null =>
  db.whole(() => {
    const key = privateKey(db);
    return key === null ? null : (createPublicKey(key).export({ format: 'jwk' }).x ?? null);
  });

const KEY_NAME = 'checkpoint_key';

function privateKey(db: Connection): KeyObject | null {
  const row = db.get<{ value: string }>('select value from keys where name = ?', KEY_NAME);
  if (row === undefined) return null;
  const key = Buffer.from(row.value, 'base64url');
  return createPrivateKey({ key, format: 'der', type: 'pkcs8' });
}

function makePrivateKey(db: Connection): KeyObject {
  const key = generateKeyPairSync('ed25519').privateKey;
  const value = key.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
  db.runOne('insert into keys (name, value) values (?, ?)', KEY_NAME, value);
  return key;
}

/** Everything here goes when its time is before `before`, and stays when it is the same. */
export class OldData {
  readonly #db: Connection;
  readonly #now: Timestamp;

  constructor(db: Connection, now: Timestamp) {
    this.#db = db;
    this.#now = now;
  }

  /** All that members wrote, by its last change, except the goal. Returns how many items went. */
  deleteContent(before: Timestamp): number {
    return (
      this.#db.run('delete from decisions where created_at < ?', before) +
      this.#db.run('delete from tasks where updated_at < ?', before) +
      this.#db.run('delete from handoffs where ifnull(accepted_at, created_at) < ?', before) +
      this.#db.run('delete from nudges where created_at < ?', before)
    );
  }

  /** The oldest events, at most `limit`, with what only helps to find them. */
  deleteEvents(options: {
    before: Timestamp;
    limit: number;
    checkpointId: Id;
    retention: RetentionSettings;
  }): { checkpoint: Checkpoint | null; more: boolean } {
    return this.#db.whole(() => this.#deleteEvents(options));
  }

  #deleteEvents({
    before,
    limit,
    checkpointId,
    retention,
  }: Parameters<OldData['deleteEvents']>[0]): ReturnType<OldData['deleteEvents']> {
    // No event is older than the one before it, so this leaves no gap.
    const cut = this.#db.get<{ seq: number; id: Id; hash: string }>(
      `select seq, event_id as id, hash from events where seq =
         (select max(seq) from (select seq, ts from events order by seq limit ?) where ts < ?)`,
      ...[limit, before],
    );
    if (cut === undefined) return { checkpoint: null, more: false };
    const count = this.#db.get<{ count: number }>(
      'select count(*) as count from events where seq <= ?',
      cut.seq,
    );
    const checkpoint = this.#addCheckpoint(cut.seq, {
      id: checkpointId,
      cutEventId: cut.id,
      cutHash: cut.hash,
      eventsDeleted: count?.count ?? 0,
      retention,
      ts: this.#now,
    });
    this.#db.run(
      'delete from reported where event_id in (select event_id from events where seq <= ?)',
      cut.seq,
    );
    this.#db.run('delete from newest_calls where seq <= ?', cut.seq);
    this.#db.run('delete from events where seq <= ?', cut.seq);
    const next = this.#db.get(
      'select 1 from events where seq = ? and ts < ?',
      ...[cut.seq + 1, before],
    );
    return { checkpoint, more: next !== undefined };
  }

  #addCheckpoint(seq: number, unsigned: Omit<Checkpoint, 'signature'>): Checkpoint {
    const text = checkpointText(unsigned);
    if (!text.ok) return this.#db.fail(new StoreError('invariant'));
    const key = privateKey(this.#db) ?? makePrivateKey(this.#db);
    const signature = sign(null, Buffer.from(text.value), key).toString('base64url');
    const { id, cutEventId, cutHash, eventsDeleted, retention, ts } = unsigned;
    this.#db.runOne(
      `insert into checkpoints
         (seq, id, cut_event_id, cut_hash, events_deleted, retention, ts, signature)
       values (?, ?, ?, ?, ?, ?, ?, ?)`,
      ...[seq, id, cutEventId, cutHash, eventsDeleted, JSON.stringify(retention), ts, signature],
    );
    return { ...unsigned, signature };
  }

  /** Approvals that are over, and calls counted on a UTC day that is `before` as a whole. */
  deleteActivity(before: Timestamp): void {
    this.#db.run(
      `delete from approvals
       where state in ('denied', 'expired', 'used') and requested_at < ?`,
      before,
    );
    this.#db.run('delete from counted_calls where day < ?', before.slice(0, 10));
  }

  deleteEndedLeases(before: Timestamp): void {
    this.#db.run('delete from ended_leases where ended_at < ?', before);
  }
}
