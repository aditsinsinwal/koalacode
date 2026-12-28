/**
 * KC-111. KC-114. KC-121. KC-126. KC-152. Listing, adding and changing members, inviting them again, revoking
 * their access, and forgetting them.
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import { type Actor, type Id, type Member, type ResponseOf, releaseLease } from '@koalacode/core';

import { issueInvite, newId } from '../access.ts';
import { record } from '../record.ts';
import { refuseInput, refuseItem } from '../refusal.ts';
import { asSession, endSession, isSame, leaseFacts, useApprovalFor } from '../rules.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

type MemberCall = Parameters<typeof record>[1] & { actor: Actor };

/** A forgotten member is no longer an item that can be changed. */
function findMember(tx: ReadTx, id: Id): Member {
  const member = tx.member(id);
  if (member !== null && member.state !== 'forgotten') return member;
  return refuseItem();
}

/** With the forgotten ones, because items still point to them (D-117, 10). */
export const readMembers = (
  _call: Call<'GET /v1/members'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/members'> => ({ items: tx.members() });

export function addMember(
  call: Call<'POST /v1/members'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/members'> {
  const { name, role, caps = { toolCallsPerDay: null, approvalsPerDay: null } } = call.body;
  refuseTakenName(tx, name);
  const member: Member = { id: newId('m'), name, role, state: 'invited', caps, joinedAt: null };
  if (role === 'owner' || role === 'operator') {
    // No approval can name a member who isn't there yet, so this refuses whenever one is needed (D-132).
    useApprovalFor(tx, call, { actionClass: 'role-change', memberId: member.id, role }, undefined);
  }
  tx.addMember(member);
  const invite = issueInvite(tx, member.id);
  record(tx, call, 'member.invited', { memberId: member.id, role });
  return { member, invite };
}

export function changeMember(
  call: Call<'PATCH /v1/members/{id}'>,
  tx: WriteTx,
): ResponseOf<'PATCH /v1/members/{id}'> {
  const member = findMember(tx, call.id);
  const { approvalId: named, ...sent } = call.body;
  const next: Member = { ...member, ...sent };
  const { id: memberId, role } = next;
  if (next.name !== member.name) refuseTakenName(tx, next.name);
  if (role !== member.role) {
    if (member.role === 'owner' && !hasOtherOwner(tx, memberId)) refuseInput('role', 'last-owner');
    const action = { actionClass: 'role-change', memberId, role } as const;
    const approvalId = useApprovalFor(tx, call, action, named);
    if (role === 'viewer') releaseLeases(call, tx, memberId);
    record(tx, call, 'member.role-changed', { memberId, from: member.role, to: role, approvalId });
  }
  const changed = (['name', 'caps'] as const).filter((key) => !isSame(next[key], member[key]));
  if (changed.length > 0) record(tx, call, 'member.changed', { memberId, changed });
  // Last, so that an owner who steps down records all of it as an owner.
  tx.saveMember(next);
  return next;
}

export function inviteMember(
  call: Call<'POST /v1/members/{id}/invites'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/members/{id}/invites'> {
  const { id, role } = findMember(tx, call.id);
  const invite = issueInvite(tx, id);
  record(tx, call, 'member.invited', { memberId: id, role });
  return invite;
}

export function revokeMember(
  call: Call<'POST /v1/members/{id}/revoke'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/members/{id}/revoke'> {
  return { tokensRevoked: endAccess(call, tx, findMember(tx, call.id).id) };
}

/** Deletes what the member wrote. The log keeps their id, so the row stays, under another name (D-130). */
export function forgetMember(
  call: Call<'POST /v1/members/{id}/forget'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/members/{id}/forget'> {
  const member = findMember(tx, call.id);
  const { id: memberId } = member;
  endAccess(call, tx, memberId);
  const itemsDeleted = tx.memory.deleteAllBy(memberId);
  record(tx, call, 'member.forgotten', { memberId, itemsDeleted });
  const forgotten: Member = { ...member, name: freeTombstone(tx), state: 'forgotten' };
  // Last, so that an owner who forgets themselves records all of it as an owner.
  tx.saveMember(forgotten);
  return forgotten;
}

function freeTombstone(tx: ReadTx): string {
  const taken = new Set(tx.members().map(({ name }) => name));
  let number = 1;
  while (taken.has(`forgotten-${number}`)) number += 1;
  return `forgotten-${number}`;
}

/** Returns how many tokens could still be used. */
function endAccess(call: MemberCall, tx: WriteTx, id: Id): number {
  if (id === call.actor.memberId && !hasOtherOwner(tx, id)) refuseInput(null, 'last-owner');
  const tokensRevoked = tx.revokeAccess(id);
  releaseLeases(call, tx, id);
  endApprovalsBy(call, tx, id);
  for (const session of tx.openSessions(id)) {
    endSession(tx, asSession(tx, session, call.context), session.sessionId);
  }
  record(tx, call, 'member.revoked', { memberId: id, tokensRevoked });
  return tokensRevoked;
}

function refuseTakenName(tx: ReadTx, name: string): void {
  if (tx.members().some((other) => other.name === name)) refuseInput('name', 'name-taken');
}

/** Another owner who can still get in. */
const hasOtherOwner = (tx: ReadTx, id: Id): boolean =>
  tx
    .members()
    .some(
      (other) =>
        other.id !== id &&
        other.role === 'owner' &&
        other.state === 'active' &&
        tx.usableTokens(other.id) > 0,
    );

/** What the member approved and nobody has used yet doesn't count any more (D-132). */
function endApprovalsBy(call: MemberCall, tx: WriteTx, memberId: Id): void {
  for (const { approval } of tx.approvals()) {
    if (approval.state !== 'approved' || approval.decidedBy !== `human:${memberId}`) continue;
    tx.saveApproval({ ...approval, state: 'expired' }, null);
    record(tx, call, 'approval.expired', { approvalId: approval.id });
  }
}

/** Ends the leases a member holds and those kept for them. Expired ones have ended already. */
function releaseLeases(call: Parameters<typeof record>[1], tx: WriteTx, memberId: Id) {
  const table = tx.leaseTable();
  for (const lease of table.leases) {
    const released = releaseLease(table, memberId, lease.id);
    if (!released.ok) continue;
    tx.applyLeases(released.value);
    record(tx, call, 'lease.released', leaseFacts(lease));
  }
}
