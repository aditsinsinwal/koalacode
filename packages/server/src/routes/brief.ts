/**
 * KC-125. KC-137. GET /v1/brief: what core may put into a member's brief, and since when (D-116).
 *
 * Reads and writes: only reads the store, through the transaction it is given.
 *
 * Everything is filtered here, before core renders and counts it.
 */
import {
  type BriefInput,
  canSeeHandoff,
  type DeltaInput,
  type Id,
  type Member,
  type ResponseOf,
  type RoomEvent,
  renderBrief,
  renderDelta,
} from '@koalacode/core';

import { visibleEvents } from '../record.ts';
import {
  concernsMember,
  currentApprovals,
  currentLeases,
  settingsOf,
  summaryOf,
  unreadNudges,
} from '../rules.ts';
import { ENDED_LEASES_KEPT_MS, type ReadTx } from '../store/store.ts';
import type { Call } from './route.ts';

/** How many events the activity digest counts. */
const DIGEST_EVENTS = 500;
/** The most events that a delta covers. */
const DELTA_EVENTS = 1_000;

export function readBrief(
  { actor, member, query }: Call<'GET /v1/brief'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/brief'> {
  const { since, budget = null } = query;
  const input = { ...visibleItems(tx, member), budget };
  const changes = since === undefined ? null : changesSince(tx, member, since);
  if (since === undefined || changes === null) {
    const events = digestEvents(tx, member);
    const cursor = events.at(-1)?.event_id;
    if (cursor === undefined) throw new Error('the log has no event that everyone sees');
    return renderBrief({ ...input, events, cursor });
  }
  return renderDelta({
    ...input,
    events: [],
    cursor: changes.at(-1)?.event_id ?? since,
    endedLeases: tx.endedLeases(),
    changes,
    // Core's type leaves out sub-agents, but it only compares this with who made each event.
    reader: actor.principal as DeltaInput['reader'],
  });
}

function visibleItems(
  tx: ReadTx,
  member: Member,
): Omit<BriefInput, 'budget' | 'events' | 'cursor'> {
  const viewer = { memberId: member.id, role: member.role };
  return {
    me: summaryOf(member),
    names: new Map(tx.members().map(({ id, name }) => [id, name])),
    goal: tx.memory.goal(),
    leases: currentLeases(tx),
    approvals: currentApprovals(tx).filter(concernsMember(tx, member)),
    nudges: unreadNudges(tx, member.id),
    tasks: tx.memory.tasks(),
    handoffs: tx.memory.handoffs().filter((handoff) => canSeeHandoff(handoff, viewer)),
    decisions: tx.memory.decisions(),
    roomBudget: settingsOf(tx).briefTokenBudget,
  };
}

/** Oldest first. */
function digestEvents(tx: ReadTx, member: Member): RoomEvent[] {
  const events: RoomEvent[] = [];
  for (const event of visibleEvents(tx, member, { order: 'newest' })) {
    events.push(event);
    if (events.length === DIGEST_EVENTS) break;
  }
  return events.reverse();
}

/**
 * What the member can see after the event `since`, oldest first. `null` when a delta isn't possible (D-116, 2).
 * An event that is hidden is never met, like one that does not exist.
 */
function changesSince(tx: ReadTx, member: Member, since: Id): RoomEvent[] | null {
  const changes: RoomEvent[] = [];
  for (const event of visibleEvents(tx, member, { order: 'newest' })) {
    if (event.event_id === since) {
      // A lease that ended before that may be deleted by now.
      const age = Date.parse(tx.now) - Date.parse(event.ts);
      return changes.length > 0 && age > ENDED_LEASES_KEPT_MS ? null : changes.reverse();
    }
    changes.push(event);
    if (changes.length > DELTA_EVENTS) return null;
  }
  return null;
}
