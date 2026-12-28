/**
 * KC-120. Deletes what is older than the owner wants, once on each UTC day (D-121).
 *
 * Reads and writes: the store, the clock it is given, and a timer.
 */
import {
  parseRequest,
  type Retention,
  type RetentionSettings,
  type RoomSettings,
  type Timestamp,
} from '@koalacode/core';

import { newId } from './access.ts';
import { endExpired } from './expiry.ts';
import { recordSystem } from './record.ts';
import { ENDED_LEASES_KEPT_MS, type Store, type WriteTx } from './store/store.ts';

const DAY_MS = 86_400_000;
/** So that the server can answer requests in between. */
const EVENTS_PER_TRANSACTION = 10_000;
/** A laptop that slept misses a timer of a day. */
const LOOK_EVERY_MS = 600_000;

/** Deletes at most `limit` events, and everything else that is due. `more` says whether events are left to delete. */
export function prune(tx: WriteTx, limit = EVENTS_PER_TRANSACTION): { more: boolean } {
  const room = tx.room();
  if (room === null) return { more: false };
  const retention = retentionOf(room.settings);
  endExpired(tx);
  const before = limitOf(retention.events, tx.now);
  const itemsDeleted = tx.old.deleteContent(limitOf(retention.content, tx.now));
  const checkpointId = newId('k');
  const { checkpoint, more } = tx.old.deleteEvents({ before, limit, checkpointId, retention });
  tx.old.deleteActivity(before);
  tx.old.deleteEndedLeases(before);
  tx.old.deleteEndedLeases(timeBefore(tx.now, ENDED_LEASES_KEPT_MS));
  if (checkpoint !== null || itemsDeleted > 0) {
    recordSystem(tx, `human:${firstOwner(tx)}`, 'retention.pruned', {
      checkpointId: checkpoint?.id ?? null,
      eventsDeleted: checkpoint?.eventsDeleted ?? 0,
      itemsDeleted,
    });
  }
  return { more };
}

/**
 * Checked again, although it was checked before it was stored: a deletion can't be undone, and `null`
 * days would mean everything. A failure stops the whole prune.
 */
function retentionOf({ retention }: RoomSettings): RetentionSettings {
  const checked = parseRequest('PATCH /v1/settings', { retention });
  if (!checked.ok || checked.value.retention === undefined) {
    throw new Error("The room's retention settings can't be read.");
  }
  return checked.value.retention;
}

const timeBefore = (now: Timestamp, ms: number): Timestamp =>
  new Date(Date.parse(now) - ms).toISOString();

/** What is before this is too old. Nothing is before the empty text. */
const limitOf = (retention: Retention, now: Timestamp): Timestamp | '' =>
  retention.keep === 'days' ? timeBefore(now, retention.days * DAY_MS) : '';

function firstOwner(tx: WriteTx): string {
  const owner = tx.members().find(({ role, state }) => role === 'owner' && state === 'active');
  if (owner === undefined) throw new Error('The room has no active owner.');
  return owner.id;
}

/** Lets the server answer what is waiting. */
const nextTurn = () => new Promise<void>((done) => setImmediate(done));

/** Prunes soon, and then on every new UTC day. After a failure it tries again at the next look. */
export function startPruning(options: {
  store: Store;
  clock: () => Date;
  /** Milliseconds between two looks at the clock. The default is 10 minutes. */
  everyMs?: number;
  /** Gets no reason, because that could hold something from the store. */
  onFailure?: () => void;
}): { stop: () => void } {
  const { store, clock, everyMs = LOOK_EVERY_MS, onFailure = () => {} } = options;
  let doneDay = '';
  let isRunning = false;
  let isStopped = false;

  const look = async (): Promise<void> => {
    if (isRunning || isStopped) return;
    isRunning = true;
    try {
      const day = clock().toISOString().slice(0, 10);
      if (day === doneDay) return;
      while (store.write((tx) => prune(tx)).more) {
        await nextTurn();
        if (isStopped) return;
      }
      store.emptyLog();
      doneDay = day;
    } catch {
      try {
        onFailure();
      } catch {
        // Whoever wants to know can't be told. The next look still comes.
      }
    } finally {
      isRunning = false;
    }
  };

  const timer = setInterval(look, everyMs);
  timer.unref();
  void nextTurn().then(look);
  return {
    stop: () => {
      isStopped = true;
      clearInterval(timer);
    },
  };
}
