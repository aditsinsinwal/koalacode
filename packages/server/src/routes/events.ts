/**
 * KC-112. POST /v1/events and GET /v1/events: what clients report, and the log that a member can see.
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import { LIMITS, type ResponseOf, type RoomEvent, resolveActor } from '@koalacode/core';

import { findVisible, isVisible, record } from '../record.ts';
import { need, refuse, refuseInput } from '../refusal.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

/** Each event has its own sub-agent and attribution. One that is refused undoes the whole batch. */
export function reportEvents(
  { actor, body, context }: Call<'POST /v1/events'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/events'> {
  const { memberId, sessionId } = actor;
  if (sessionId === null) return refuseInput('Koala-Session', 'missing');
  const known = { sessions: tx.sessions(), subagents: tx.subagents() };
  const client = known.sessions.get(sessionId)?.client ?? context.client;

  const recorded = body.events.map((event, index) => {
    const { clientEventId, kind, data, subagentId, correlationId, causationId, model } = event;
    const claim = { memberId, sessionId, subagentId };
    const reporter = need(resolveActor(claim, known, { allowEnded: true }));
    if (kind === 'subagent.ended') {
      const field = `events[${index}].data`;
      if (data.sessionId !== sessionId) refuseInput(`${field}.sessionId`, 'not-allowed');
      if (known.subagents.get(data.subagentId)?.sessionId !== sessionId) {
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
  const { after = null, limit = LIMITS.pageSize } = query;
  if (after !== null && findVisible(tx, member, after) === null) {
    refuse({ code: 'notFound', params: { what: 'item' } });
  }
  // One more than asked for tells whether there is more.
  const found: RoomEvent[] = [];
  let next = after;
  while (found.length <= limit) {
    const batch = tx.events({ after: next, limit: LIMITS.pageSize }) ?? [];
    found.push(...batch.filter((event) => isVisible(event, member)));
    next = batch.at(-1)?.event_id ?? null;
    if (next === null) break;
  }
  return { items: found.slice(0, limit), more: found.length > limit };
}
