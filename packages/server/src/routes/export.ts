/**
 * KC-121. The whole room as one document (D-130).
 *
 * Reads and writes: the store, through the transaction it is given. It only reads.
 */
import type { ResponseOf, RoomEvent } from '@koalacode/core';

import { refuseItem } from '../refusal.ts';
import { currentApprovals, currentLeases } from '../rules.ts';
import type { ReadTx } from '../store/store.ts';
import type { Call } from './route.ts';

const EVENTS_PER_READ = 1_000;

/** With what is private, for the owner. Every list is oldest first. */
export function exportRoom(
  _call: Call<'GET /v1/export'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/export'> {
  const { id, settings } = tx.room() ?? refuseItem();
  const goal = tx.memory.goal();
  return {
    format: 'koalacode-export-1',
    exportedAt: tx.now,
    room: { id, name: settings.roomName },
    settings,
    members: tx.members(),
    events: allEvents(tx),
    checkpoints: tx.checkpoints(),
    checkpointPublicKey: tx.checkpointKey(),
    goals: goal === null ? [] : [goal],
    decisions: tx.memory.decisions().reverse(),
    tasks: tx.memory.tasks().reverse(),
    handoffs: tx.memory.handoffs().reverse(),
    nudges: tx.memory.nudges().reverse(),
    approvals: currentApprovals(tx),
    leases: currentLeases(tx),
  };
}

function allEvents(tx: ReadTx): RoomEvent[] {
  const events: RoomEvent[] = [];
  let page: RoomEvent[];
  do {
    page = tx.events({ after: events.at(-1)?.event_id ?? null, limit: EVENTS_PER_READ }) ?? [];
    for (const event of page) events.push(event);
  } while (page.length === EVENTS_PER_READ);
  return events;
}
