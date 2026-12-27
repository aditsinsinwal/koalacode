/**
 * KC-112. Ends the leases and approvals that ran out, with an event for each (D-112, 1 and 2).
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import { expireApprovals } from '@koalacode/core';

import { recordSystem } from './record.ts';
import { need } from './refusal.ts';
import type { WriteTx } from './store/store.ts';

/** Runs before every change. Also ends those of members whose access was revoked. */
export function endExpired(tx: WriteTx): void {
  endLeases(tx);
  endApprovals(tx);
}

function endLeases(tx: WriteTx): void {
  const { leases, lastFence, now } = tx.leaseTable();
  const over = leases.filter(({ expiresAt }) => expiresAt <= now);
  if (over.length === 0) return;
  tx.applyLeases({ changed: [], ended: over.map(({ id }) => id), lastFence });
  for (const { id: leaseId, memberId, globs, fence, expiresAt } of over) {
    const data = { leaseId, globs, fence, expiresAt };
    recordSystem(tx, `human:${memberId}`, 'lease.expired', data);
  }
}

function endApprovals(tx: WriteTx): void {
  const approvals = tx.approvals().map(({ approval }) => approval);
  for (const approval of need(expireApprovals(approvals, tx.now))) {
    tx.saveApproval(approval, null);
    recordSystem(tx, approval.onBehalfOf, 'approval.expired', { approvalId: approval.id });
  }
}
