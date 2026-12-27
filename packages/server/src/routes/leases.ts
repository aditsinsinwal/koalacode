/**
 * KC-113. Leases: reading, claiming, giving back and breaking them (D-113).
 *
 * Reads and writes: the store, through the transaction it is given.
 */

import type { Id, Lease, ResponseOf } from '@koalacode/core';
import * as core from '@koalacode/core';

import { newId } from '../access.ts';
import { record } from '../record.ts';
import { need, refuseInput, refuseItem } from '../refusal.ts';
import { claimantOf, leaseFacts, settingsOf, useApproval } from '../rules.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

/** Characters in the globs of all leases that a member holds. */
const MEMBER_GLOBS = 16_384;

export function readLeases(
  _call: Call<'GET /v1/leases'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/leases'> {
  return { items: tx.leaseTable().leases.filter(({ expiresAt }) => expiresAt > tx.now) };
}

export function claimLease(
  call: Call<'POST /v1/leases'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/leases'> {
  const { taskId, ...claim } = call.body;
  // There are no tasks before KC-119.
  if (taskId !== undefined) refuseItem();
  const table = tx.leaseTable();
  const claimant = claimantOf(tx, call.actor);
  const claimed = need(core.claimLease(table, claimant, { leaseId: newId('l'), ...claim }));
  const { lease, outcome } = claimed;
  tx.applyLeases(claimed);
  const held = globsHeld(tx.leaseTable().leases, claimant.memberId);
  if (held > MEMBER_GLOBS && held > globsHeld(table.leases, claimant.memberId)) {
    refuseInput('globs', 'too-long');
  }

  const changed = new Map(claimed.changed.map((each) => [each.id, each]));
  for (const before of table.leases) {
    if (before.id === lease.id) continue;
    const after = changed.get(before.id);
    if (after !== undefined) record(tx, call, 'lease.renewed', leaseFacts(after));
    if (claimed.ended.includes(before.id)) {
      record(tx, call, 'lease.released', leaseFacts(before));
    }
  }
  const data = leaseFacts(lease);
  const previous = table.leases.find(({ id }) => id === lease.id);
  if (outcome === 'renewed') record(tx, call, 'lease.renewed', data);
  else if (previous !== undefined) {
    record(tx, call, 'lease.taken-over', { ...data, from: previous.holder });
  } else if (lease.reservedFor !== null) {
    record(tx, call, 'lease.pending', { ...data, reservedFor: lease.reservedFor });
  } else record(tx, call, 'lease.granted', data);
  return lease;
}

/** Characters in the globs of a member's leases, with those kept for them. */
function globsHeld(leases: readonly Lease[], memberId: Id): number {
  return leases
    .filter((lease) => (lease.reservedFor ?? lease.memberId) === memberId)
    .flatMap(({ globs }) => globs)
    .reduce((sum, glob) => sum + Array.from(glob).length, 0);
}

export function releaseLease(
  call: Call<'DELETE /v1/leases/{id}'>,
  tx: WriteTx,
): ResponseOf<'DELETE /v1/leases/{id}'> {
  const lease = findLease(tx, call.id);
  tx.applyLeases(need(core.releaseLease(tx.leaseTable(), call.member.id, lease.id)));
  record(tx, call, 'lease.released', leaseFacts(lease));
  return {};
}

export function breakLease(
  call: Call<'POST /v1/leases/{id}/break'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/leases/{id}/break'> {
  const lease = findLease(tx, call.id);
  const { approvalId: named } = call.body;
  // Of the approved ones, only the one that was sent counts.
  const records = tx
    .approvals()
    .filter(({ approval: { id, state } }) => (named ?? id) === id || state !== 'approved');
  const { approvalId } = need(
    core.checkApproval(
      settingsOf(tx).approvalPolicy,
      { actionClass: 'lease-break', leaseId: lease.id },
      { person: call.actor.onBehalfOf, role: call.member.role },
      records,
      tx.now,
    ),
  );
  const found = records.find(({ approval }) => approval.id === approvalId);
  if (found !== undefined) useApproval(tx, call, found.approval, lease.id);
  tx.applyLeases(need(core.breakLease(tx.leaseTable(), lease.id)));
  record(tx, call, 'lease.broken', { ...leaseFacts(lease), approvalId });
  return {};
}

const findLease = (tx: ReadTx, id: Id): Lease =>
  tx.leaseTable().leases.find((lease) => lease.id === id) ?? refuseItem();
