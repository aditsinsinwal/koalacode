/**
 * KC-111. KC-114. Adding a member, inviting them again, and revoking their access.
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import { type Id, type Member, type ResponseOf, releaseLease } from '@koalacode/core';

import { issueInvite, newId } from '../access.ts';
import { record } from '../record.ts';
import { refuseInput, refuseItem } from '../refusal.ts';
import { asSession, endSession, leaseFacts } from '../rules.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

/** A forgotten member is no longer an item that can be changed. */
function findMember(tx: ReadTx, id: Id): Member {
  const member = tx.member(id);
  if (member !== null && member.state !== 'forgotten') return member;
  return refuseItem();
}

export function addMember(
  call: Call<'POST /v1/members'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/members'> {
  const { name, role, caps = { toolCallsPerDay: null, approvalsPerDay: null } } = call.body;
  if (tx.members().some((other) => other.name === name)) refuseInput('name', 'name-taken');
  const member: Member = { id: newId('m'), name, role, state: 'invited', caps, joinedAt: null };
  tx.addMember(member);
  const invite = issueInvite(tx, member.id);
  record(tx, call, 'member.invited', { memberId: member.id, role });
  return { member, invite };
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
  const { id } = findMember(tx, call.id);
  if (id === call.actor.memberId && !hasOtherOwner(tx, id)) refuseInput(null, 'last-owner');
  const tokensRevoked = tx.revokeAccess(id);
  releaseLeases(call, tx, id);
  for (const session of tx.openSessions(id)) {
    endSession(tx, asSession(tx, session, call.context), session.sessionId);
  }
  record(tx, call, 'member.revoked', { memberId: id, tokensRevoked });
  return { tokensRevoked };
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

/** Ends the leases a member holds and those kept for them. Expired ones have ended already. */
function releaseLeases(call: Call<'POST /v1/members/{id}/revoke'>, tx: WriteTx, memberId: Id) {
  const table = tx.leaseTable();
  for (const lease of table.leases) {
    const released = releaseLease(table, memberId, lease.id);
    if (!released.ok) continue;
    tx.applyLeases(released.value);
    record(tx, call, 'lease.released', leaseFacts(lease));
  }
}
