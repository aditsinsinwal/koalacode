/**
 * KC-112. KC-137. POST /v1/events and GET /v1/events: what clients report, and the log that a member can see.
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import { LIMITS, type ResponseOf, type RoomEvent } from '@koalacode/core';

import { findVisible, record, visibleEvents } from '../record.ts';
import { refuseInput, refuseItem } from '../refusal.ts';
import { actorOf } from '../rules.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

/** Each event has its own sub-agent and attribution. One that is refused undoes the whole batch. */
export function reportEvents(
  { actor, body, context }: Call<'POST /v1/events'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/events'> {
  const { memberId, sessionId } = actor;
  if (sessionId === null) return refuseInput('Koala-Session', 'missing');
  const client = tx.session(sessionId)?.client ?? context.client;

  const recorded = body.events.map((event, index) => {
    const { clientEventId, kind, data, subagentId, correlationId, causationId, model } = event;
    const claim = { memberId, sessionId, subagentId };
    const reporter = actorOf(tx, claim, { allowEnded: true });
    if (kind === 'subagent.ended') {
      const field = `events[${index}].data`;
      if (data.sessionId !== sessionId) refuseInput(`${field}.sessionId`, 'not-allowed');
      if (tx.subagentChain(data.subagentId)[0]?.sessionId !== sessionId) {
        refuseInput(`${field}.subagentId`, 'not-allowed');
      }
    }
    const first = tx.reportedAs(sessionId, clientEventId);
    if (first !== null) return { clientEventId, eventId: first };
    const about = { ...context, client, correlationId, causationId, model };
    const eventId = record(tx, { actor: reporter, context: about }, kind, data);
    tx.addReported({ sessionId, clientEventId, eventId });
    return { clientEventId, eventId };
  });
  return { recorded };
}

export function readEvents(
  { member, query }: Call<'GET /v1/events'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/events'> {
  const { after = null, limit = LIMITS.pageSize, order = 'oldest' } = query;
  if (after !== null && findVisible(tx, member, after) === null) {
    refuseItem();
  }
  const found: RoomEvent[] = [];
  for (const event of visibleEvents(tx, member, { order, after })) {
    found.push(event);
    // One more than asked for tells whether there is more.
    if (found.length > limit) break;
  }
  return { items: found.slice(0, limit), more: found.length > limit };
}
