/**
 * KC-119. Handoffs and nudges: who sees them, sending, accepting and reading (D-105, D-115).
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import {
  acceptLeases,
  canSeeHandoff,
  type Handoff,
  handOffLeases,
  type Id,
  LIMITS,
  type Nudge,
  type ResponseOf,
} from '@koalacode/core';

import { newId } from '../access.ts';
import { record } from '../record.ts';
import { need, refuse, refuseInput, refuseItem } from '../refusal.ts';
import {
  authorship,
  claimantOf,
  leaseFacts,
  memberOf,
  pageOf,
  recordGivers,
  storedText,
} from '../rules.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

export function readHandoffs(
  { member, query }: Call<'GET /v1/handoffs'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/handoffs'> {
  const viewer = { memberId: member.id, role: member.role };
  const visible = tx.memory.handoffs().filter((handoff) => canSeeHandoff(handoff, viewer));
  return pageOf(
    visible,
    query,
    ({ state, to }) =>
      (query.state === undefined || state === query.state) &&
      (query.to === undefined || to.memberId === member.id),
  );
}

export function sendHandoff(
  call: Call<'POST /v1/handoffs'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/handoffs'> {
  const { to, channel = 'shared', draftedBy, taskId = null, commit = null, ...sent } = call.body;
  // A viewer could never accept it (D-115, 10).
  if (memberOf(tx, to.memberId).role === 'viewer') refuseInput('to.memberId', 'not-allowed');
  if (taskId !== null && tx.memory.task(taskId) === null) refuseItem();
  const claimant = claimantOf(tx, call.actor);
  const leaseIds = sent.leaseIds ?? [];
  const change = need(handOffLeases(tx.leaseTable(), claimant, leaseIds, to.memberId));
  tx.applyLeases(change);
  const moved = change.changed.toSorted((a, b) => a.fence - b.fence);

  const { branch, worktree } = sent;
  const handoff: Handoff = {
    id: newId('h'),
    ...authorship(call, tx),
    to,
    channel,
    state: 'open',
    draftedBy,
    done: storedText(sent.done, LIMITS.itemText),
    remaining: storedText(sent.remaining, LIMITS.itemText),
    openQuestions: storedText(sent.openQuestions, LIMITS.itemText),
    taskId,
    branch: branch === undefined ? null : storedText(branch, LIMITS.branch),
    commit,
    worktree: worktree === undefined ? null : storedText(worktree, LIMITS.worktree),
    leaseIds: moved.map(({ id }) => id),
    acceptedAt: null,
  };
  tx.memory.addHandoff(handoff);
  for (const lease of moved) {
    record(tx, call, 'lease.pending', { ...leaseFacts(lease), reservedFor: to.memberId });
  }
  const { id: handoffId } = handoff;
  const data = { handoffId, toMemberId: to.memberId, toClient: to.client };
  record(tx, call, 'handoff.posted', { ...data, leaseIds: handoff.leaseIds }, channel);
  return handoff;
}

export function acceptHandoff(
  call: Call<'POST /v1/handoffs/{id}/accept'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/handoffs/{id}/accept'> {
  const { member } = call;
  // For anyone else it does not exist, whether they can see it or not.
  const handoff =
    tx.memory.handoffs().find(({ id, to }) => id === call.id && to.memberId === member.id) ??
    refuseItem();
  if (handoff.state !== 'open') refuse({ code: 'alreadyDecided', params: { what: 'handoff' } });
  const { id: handoffId, leaseIds, channel } = handoff;
  const table = tx.leaseTable();
  const change = need(acceptLeases(table, claimantOf(tx, call.actor), leaseIds));
  tx.applyLeases(change);
  tx.memory.acceptHandoff(handoffId, tx.now);

  // Only a lease that moved has a new fence.
  const leases = change.changed
    .filter(({ fence }) => fence > table.lastFence)
    .toSorted((a, b) => a.fence - b.fence);
  const holders = new Map(table.leases.map(({ id, holder }) => [id, holder]));
  recordGivers(tx, call, table.leases, change, new Set(leases.map(({ id }) => id)));
  for (const lease of leases) {
    const from = holders.get(lease.id) ?? lease.holder;
    record(tx, call, 'lease.taken-over', { ...leaseFacts(lease), from });
  }
  record(tx, call, 'handoff.accepted', { handoffId, leaseIds }, channel);
  return { handoff: { ...handoff, state: 'accepted', acceptedAt: tx.now }, leases };
}

/** Owners and operators get only their own too, so this is stricter than core's filter (D-115, 7). */
export function readNudges(
  { member, query }: Call<'GET /v1/nudges'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/nudges'> {
  const isTo = ({ toMemberId }: Nudge) => toMemberId === member.id;
  const own = tx.memory
    .nudges()
    .filter((nudge) => isTo(nudge) || nudge.onBehalfOf === `human:${member.id}`);
  return pageOf(
    own,
    query,
    (nudge) => query.unread !== true || (isTo(nudge) && nudge.readAt === null),
  );
}

export function sendNudge(
  call: Call<'POST /v1/nudges'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/nudges'> {
  const { toMemberId, text, channel = 'private' } = call.body;
  memberOf(tx, toMemberId);
  const nudge: Nudge = {
    id: newId('n'),
    ...authorship(call, tx),
    toMemberId,
    channel,
    text: storedText(text, LIMITS.nudgeText),
    readAt: null,
  };
  tx.memory.addNudge(nudge);
  record(tx, call, 'nudge.sent', { nudgeId: nudge.id, toMemberId }, channel);
  return nudge;
}

/** Says nothing about ids that are unknown, already read, or for someone else. */
export function markNudgesRead(
  call: Call<'POST /v1/nudges/read'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/nudges/read'> {
  const named: ReadonlySet<Id> = new Set(call.body.nudgeIds);
  const unread = tx.memory
    .nudges()
    .filter(({ toMemberId, readAt }) => toMemberId === call.member.id && readAt === null)
    .filter(({ id }) => named.has(id));
  for (const { id: nudgeId, channel } of unread) {
    tx.memory.readNudge(nudgeId, tx.now);
    record(tx, call, 'nudge.read', { nudgeId }, channel);
  }
  return {};
}
