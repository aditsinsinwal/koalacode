/**
 * KC-111. Records what a request did, with who did it.
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import type {
  Actor,
  EventData,
  EventKind,
  Id,
  RequestContext,
  UnsealedEvent,
} from '@koalacode/core';

import { newId } from './access.ts';
import type { WriteTx } from './store/store.ts';

/** For a request without a token: the member it made or let in. */
export const person = (memberId: Id): Actor => ({
  principal: `human:${memberId}`,
  onBehalfOf: `human:${memberId}`,
  memberId,
  sessionId: null,
});

export function record<K extends EventKind>(
  tx: WriteTx,
  { actor, context }: { actor: Actor; context: RequestContext },
  kind: K,
  data: EventData[K],
): void {
  const { causationId } = context;
  const isKnown = causationId !== null && tx.events({ after: causationId, limit: 1 }) !== null;
  tx.append({
    event_id: newId('e'),
    actor_id: actor.principal,
    on_behalf_of: actor.onBehalfOf,
    causation_id: isKnown ? causationId : null,
    correlation_id: context.correlationId,
    client: context.client,
    model: actor.sessionId === null ? 'unknown' : context.model,
    channel: 'shared',
    kind,
    data,
  } as Omit<UnsealedEvent, 'ts'>);
}
