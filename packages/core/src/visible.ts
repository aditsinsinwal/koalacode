/**
 * KC-104. The channel filter: which events, handoffs and nudges a member can see (brief §3, D-105).
 *
 * Purity: pure.
 * Reads: only its arguments.
 *
 * Every read path uses these functions, and counts only what is left after them. Anything unclear is
 * hidden: an unknown role sees nothing, and a channel that is not `shared` counts as `private`.
 */
import type { Channel, RoomEvent } from './events.ts';
import type { Id } from './ids.ts';
import type { Handoff, Nudge } from './memory.ts';
import { type HumanPrincipal, ROLES, type Role } from './principals.ts';

/** The member who reads. For an agent, the person it acts for. */
export interface Viewer {
  memberId: Id;
  role: Role;
}

/** The one rule for all three. `addresseeId` is `null` when the item is addressed to nobody. */
function canSee(
  channel: Channel,
  author: HumanPrincipal,
  addresseeId: Id | null,
  viewer: Viewer,
): boolean {
  if (!ROLES.includes(viewer.role)) return false;
  return (
    channel === 'shared' ||
    viewer.role === 'owner' ||
    viewer.role === 'operator' ||
    author === `human:${viewer.memberId}` ||
    addresseeId === viewer.memberId
  );
}

/** Lease and approval events are visible to every member, because others have to work around them. */
export function canSeeEvent(event: RoomEvent, viewer: Viewer): boolean {
  const open = event.kind.startsWith('lease.') || event.kind.startsWith('approval.');
  const addresseeId =
    event.kind === 'handoff.posted' || event.kind === 'nudge.sent' ? event.data.toMemberId : null;
  return canSee(open ? 'shared' : event.channel, event.on_behalf_of, addresseeId, viewer);
}

export function canSeeHandoff(handoff: Handoff, viewer: Viewer): boolean {
  return canSee(handoff.channel, handoff.onBehalfOf, handoff.to.memberId, viewer);
}

export function canSeeNudge(nudge: Nudge, viewer: Viewer): boolean {
  return canSee(nudge.channel, nudge.onBehalfOf, nudge.toMemberId, viewer);
}
