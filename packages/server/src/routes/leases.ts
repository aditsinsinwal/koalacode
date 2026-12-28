/**
 * KC-113. KC-119. KC-126. KC-150. Leases: reading, claiming, giving back and breaking them (D-113, D-131).
 *
 * Reads and writes: the store, through the transaction it is given.
 */

import type { Id, Lease, ResponseOf } from '@koalacode/core';
import * as core from '@koalacode/core';

import { newId } from '../access.ts';
import { record } from '../record.ts';
import { need, refuseInput, refuseItem } from '../refusal.ts';
import { claimantOf, currentLeases, leaseFacts, recordGivers, useApprovalFor } from '../rules.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

export function readLeases(
  _call: Call<'GET /v1/leases'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/leases'> {
  return { items: currentLeases(tx) };
}

export function claimLease(
  call: Call<'POST /v1/leases'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/leases'> {
  const { taskId } = call.body;
  if (taskId !== undefined && tx.memory.task(taskId) === null) refuseItem();
  const table = tx.leaseTable();
  const claimant = claimantOf(tx, call.actor);
  const claimed = need(core.claimLease(table, claimant, { leaseId: newId('l'), ...call.body }));
  const { lease, outcome } = claimed;
  tx.applyLeases(claimed);
  const before = heldBy(table.leases, claimant.memberId);
  const held = heldBy(tx.leaseTable().leases, claimant.memberId);
  if (held.length > core.LIMITS.memberLeases && held.length > before.length) {
    refuseInput('globs', 'too-many');
  }
  const characters = globsIn(held);
  if (characters > core.LIMITS.memberGlobs && characters > globsIn(before)) {
    refuseInput('globs', 'too-long');
  }

  recordGivers(tx, call, table.leases, claimed, new Set([lease.id]));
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

/** A member's leases, with those kept for them. */
const heldBy = (leases: readonly Lease[], memberId: Id): Lease[] =>
  leases.filter((lease) => (lease.reservedFor ?? lease.memberId) === memberId);

/** Characters in the globs of these leases. */
const globsIn = (leases: readonly Lease[]): number =>
  leases.flatMap(({ globs }) => globs).reduce((sum, glob) => sum + Array.from(glob).length, 0);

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
  const action = { actionClass: 'lease-break', leaseId: lease.id } as const;
  const approvalId = useApprovalFor(tx, call, action, call.body.approvalId);
  tx.applyLeases(need(core.breakLease(tx.leaseTable(), lease.id)));
  record(tx, call, 'lease.broken', { ...leaseFacts(lease), approvalId });
  return {};
}

const findLease = (tx: ReadTx, id: Id): Lease =>
  tx.leaseTable().leases.find((lease) => lease.id === id) ?? refuseItem();
