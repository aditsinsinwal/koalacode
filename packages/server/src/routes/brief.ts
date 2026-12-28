/**
 * KC-125. GET /v1/brief: what core may put into a member's brief, and since when (D-116).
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

import { isVisible, newestEvents } from '../record.ts';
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
  const shared = new Set(input.handoffs.filter((h) => h.channel === 'shared').map((h) => h.id));
  const history = () => briefHistory(tx, member, shared);
  const delta = since === undefined ? null : changesSince(history(), since, tx.now);
  if (delta === null) {
    return renderBrief({ ...input, ...digestEvents(history()) });
  }
  return renderDelta({
    ...input,
    events: [],
    ...delta,
    endedLeases: tx.endedLeases(),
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

interface Entry {
  event: RoomEvent;
  cursor: Id;
}

function* briefHistory(
  tx: ReadTx,
  member: Member,
  shared: ReadonlySet<Id>,
): Generator<Entry, void> {
  for (const event of newestEvents(tx)) {
    if (isVisible(event, member)) {
      yield { event, cursor: event.event_id };
    } else if (
      (event.kind === 'handoff.posted' || event.kind === 'handoff.accepted') &&
      shared.has(event.data.handoffId)
    ) {
      const action = event.kind === 'handoff.posted' ? 'posted' : 'accepted';
      yield { event, cursor: `${action}_${event.data.handoffId}` };
    }
  }
}

function digestEvents(history: Iterable<Entry>): { events: RoomEvent[]; cursor: Id } {
  const events: RoomEvent[] = [];
  let cursor: Id | undefined;
  for (const entry of history) {
    cursor ??= entry.cursor;
    if (entry.cursor !== entry.event.event_id) continue;
    events.push(entry.event);
    if (events.length === DIGEST_EVENTS) break;
  }
  if (cursor === undefined) throw new Error('the log has no event that everyone sees');
  return { events: events.reverse(), cursor };
}

function changesSince(
  history: Iterable<Entry>,
  since: Id,
  now: string,
): { changes: RoomEvent[]; cursor: Id } | null {
  const changes: RoomEvent[] = [];
  let cursor = since;
  for (const entry of history) {
    if (entry.cursor === since) {
      const age = Date.parse(now) - Date.parse(entry.event.ts);
      if (changes.length > 0 && age > ENDED_LEASES_KEPT_MS) return null;
      return { changes: changes.reverse(), cursor };
    }
    if (changes.length === 0) cursor = entry.cursor;
    changes.push(entry.event);
    if (changes.length > DELTA_EVENTS) return null;
  }
  return null;
}
