/**
 * KC-113. Approvals: reading them, asking for one, and deciding (D-106, D-113).
 *
 * Reads and writes: the store, through the transaction it is given.
 */

import type { Approval, ApprovalSubject, ResponseOf, SaltedHash } from '@koalacode/core';
import * as core from '@koalacode/core';

import { newId } from '../access.ts';
import { record } from '../record.ts';
import { need, refuseItem } from '../refusal.ts';
import { approvalsFor, guardsOf, settingsOf } from '../rules.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

/** Oldest first. One that ran out says so, even when no change has ended it yet. */
function currentApprovals(tx: ReadTx): Approval[] {
  const stored = tx.approvals().map(({ approval }) => approval);
  const expired = new Map(
    need(core.expireApprovals(stored, tx.now)).map((each) => [each.id, each]),
  );
  return stored.map((approval) => expired.get(approval.id) ?? approval);
}

/** The cursor is the id of the last approval on the page before. */
export function readApprovals(
  { query }: Call<'GET /v1/approvals'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/approvals'> {
  const { state, actionClass, cursor, limit = core.LIMITS.pageSize } = query;
  const all = currentApprovals(tx).reverse();
  const last = all.findIndex(({ id }) => id === cursor);
  if (cursor !== undefined && last === -1) refuseItem();
  const found = all
    .slice(last + 1)
    .filter((each) => state === undefined || each.state === state)
    .filter(({ subject }) => actionClass === undefined || subject.actionClass === actionClass);
  const items = found.slice(0, limit);
  return { items, nextCursor: found.length > limit ? (items.at(-1)?.id ?? null) : null };
}

export const readApproval = (
  { id }: Call<'GET /v1/approvals/{id}'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/approvals/{id}'> =>
  currentApprovals(tx).find((approval) => approval.id === id) ?? refuseItem();

export function requestApproval(
  call: Call<'POST /v1/approvals'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/approvals'> {
  const { actor, member } = call;
  const input = {
    id: newId('a'),
    ...wanted(call, tx),
    requestedBy: actor.principal,
    onBehalfOf: actor.onBehalfOf,
  };
  const { approval, created } = need(core.requestApproval(input, currentApprovals(tx), tx.now));
  if (!created) return approval;
  const usage = { used: tx.approvalsToday(member.id), counted: false };
  need(core.checkCap(member.caps, 'approvalsPerDay', usage, tx.now));
  tx.addApproval(approval);
  const { id: approvalId, subject, expiresAt } = approval;
  record(tx, call, 'approval.requested', { approvalId, subject, expiresAt });
  return approval;
}

/** What the approval is for. Refuses one that could not matter (D-113, 4 and 6). */
function wanted(
  { actor, body, member }: Call<'POST /v1/approvals'>,
  tx: ReadTx,
): { subject: ApprovalSubject; callHash: SaltedHash | null } {
  if ('subject' in body) {
    const { subject } = body;
    const matters =
      subject.actionClass === 'lease-break'
        ? tx.leaseTable().leases.some(({ id }) => id === subject.leaseId)
        : (tx.member(subject.memberId)?.state ?? 'forgotten') !== 'forgotten';
    return matters ? { subject, callHash: null } : refuseItem();
  }
  const decided = tx.decidedCall(member.id, body.callId)?.data ?? refuseItem();
  const { callHash } = decided;
  const { approvalPolicy, protectedPaths } = settingsOf(tx);
  const requester = { person: actor.onBehalfOf, role: member.role };
  const records = approvalsFor(tx, callHash);
  const lacking = guardsOf(decided, protectedPaths).find(
    ({ action }) => !core.checkApproval(approvalPolicy, action, requester, records, tx.now).ok,
  );
  return lacking === undefined ? refuseItem() : { subject: lacking.subject, callHash };
}

export function decideApproval(
  call: Call<'POST /v1/approvals/{id}/decision'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/approvals/{id}/decision'> {
  const { actor, body, member } = call;
  const { decision: state } = body;
  const approval = currentApprovals(tx).find(({ id }) => id === call.id) ?? refuseItem();
  const { approvalPolicy } = settingsOf(tx);
  const decider = { principal: actor.principal, role: member.role };
  const { soleHumanSelfApproval } = need(
    core.checkDecider(approvalPolicy, approval, decider, state, tx.members()),
  );
  const decision = { state, decidedBy: actor.onBehalfOf, soleHumanSelfApproval };
  const decided = need(core.settleApproval(approval, decision, tx.now));
  tx.saveApproval(decided, null);
  record(tx, call, 'approval.decided', { approvalId: approval.id, state, soleHumanSelfApproval });
  return decided;
}
