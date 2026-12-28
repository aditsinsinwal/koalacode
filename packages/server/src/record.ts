/**
 * KC-111. KC-112. KC-119. KC-125. KC-132. KC-133. KC-137. Records what happened, with who did it.
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import {
  type Actor,
  type Channel,
  canNameCause,
  canSeeEvent,
  type EventData,
  type EventKind,
  type HumanPrincipal,
  type Id,
  isOpenKind,
  LIMITS,
  type Member,
  type RequestContext,
  type RoomEvent,
  type UnsealedEvent,
} from '@koalacode/core';

import { newId } from './access.ts';
import type { ReadTx, WriteTx } from './store/store.ts';

/** For a request without a token: the member it made or let in. */
export const person = (memberId: Id): Actor => ({
  principal: `human:${memberId}`,
  onBehalfOf: `human:${memberId}`,
  memberId,
  sessionId: null,
});

/** The channel filter of every read of the log. */
export const isVisible = (event: RoomEvent, { id: memberId, role }: Member): boolean =>
  canSeeEvent(event, { memberId, role });

/** `null` for an event that does not exist, and for one that the member can't see. */
export function findVisible(tx: ReadTx, member: Member, id: Id): RoomEvent | null {
  const event = tx.event(id);
  return event !== null && isVisible(event, member) ? event : null;
}

/**
 * What the member can see of the log, in this order. `after` is the event to go on from. Reads only as far as
 * it is asked for.
 */
export function* visibleEvents(
  tx: ReadTx,
  member: Member,
  { order, after = null }: { order: 'oldest' | 'newest'; after?: Id | null },
): Generator<RoomEvent, void> {
  const limit = LIMITS.pageSize;
  let last = after;
  do {
    const batch: RoomEvent[] =
      (order === 'newest'
        ? tx.eventsBefore({ before: last, limit })
        : tx.events({ after: last, limit })) ?? [];
    for (const event of batch) {
      if (isVisible(event, member)) yield event;
    }
    last = batch.at(-1)?.event_id ?? null;
  } while (last !== null);
}

/**
 * What the session is doesn't matter for these: only an item with a private channel makes them private
 * (D-116, 8). The same goes for every open kind, and those have no such item (D-122, 1).
 */
const ALWAYS_SHARED: ReadonlySet<EventKind> = new Set<EventKind>([
  'goal.set',
  'decision.recorded',
  'task.created',
  'task.changed',
  'handoff.posted',
  'handoff.accepted',
]);

/** Private when the item it is about is, or else when the session is (D-115, 2; D-116, 8). Returns the id of the new event. */
export function record<K extends EventKind>(
  tx: WriteTx,
  { actor, context }: { actor: Actor; context: RequestContext },
  kind: K,
  data: EventData[K],
  itemChannel: Channel = 'shared',
): Id {
  const sessionChannel =
    actor.sessionId === null || ALWAYS_SHARED.has(kind) || isOpenKind(kind)
      ? 'shared'
      : tx.channelOf(actor.sessionId);
  const channel = itemChannel === 'shared' ? sessionChannel : 'private';
  return append(tx, kind, data, {
    actor_id: actor.principal,
    on_behalf_of: actor.onBehalfOf,
    causation_id: causeOf(tx, { kind, data, channel }, actor.memberId, context.causationId),
    correlation_id: context.correlationId,
    client: context.client,
    model: actor.sessionId === null ? 'unknown' : context.model,
    channel,
  });
}

/** For what the server does by itself, to something of this person. */
export function recordSystem<K extends EventKind>(
  tx: WriteTx,
  onBehalfOf: HumanPrincipal,
  kind: K,
  data: EventData[K],
): Id {
  return append(tx, kind, data, {
    actor_id: 'system',
    on_behalf_of: onBehalfOf,
    causation_id: null,
    correlation_id: 'unknown',
    client: 'server',
    model: 'unknown',
    channel: 'shared',
  });
}

/** The log would tell others that a hidden event exists, so its id is not always kept (D-122, 2). */
function causeOf(
  tx: ReadTx,
  event: { kind: EventKind; data: object; channel: Channel },
  memberId: Id,
  causationId: Id | null,
): Id | null {
  const member = causationId === null ? null : tx.member(memberId);
  if (causationId === null || member === null) return null;
  const cause = findVisible(tx, member, causationId);
  return cause !== null && canNameCause(event as RoomEvent, cause) ? causationId : null;
}

type Attribution = Omit<UnsealedEvent, 'event_id' | 'ts' | 'kind' | 'data'>;

function append(tx: WriteTx, kind: EventKind, data: object, by: Attribution): Id {
  const event = { event_id: newId('e'), ...by, kind, data };
  return tx.append(event as Omit<UnsealedEvent, 'ts'>).event_id;
}
