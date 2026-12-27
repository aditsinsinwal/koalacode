/**
 * KC-113. What decisions, leases and approvals share: who claims, what needs an approval, and using one up.
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import {
  type Actor,
  type Approval,
  type ApprovalSubject,
  type Claimant,
  type EventData,
  type GuardedAction,
  type Id,
  type Lease,
  type LeaseEventData,
  protectedPaths,
  type RepoGlob,
  type RequestContext,
  type RoomSettings,
  type SaltedHash,
} from '@koalacode/core';

import { record } from './record.ts';
import type { ReadTx, WriteTx } from './store/store.ts';

export function settingsOf(tx: ReadTx): RoomSettings {
  const room = tx.room();
  if (room === null) throw new Error('the room is gone');
  return room.settings;
}

/** A sub-agent uses the leases of its session. */
export function claimantOf(tx: ReadTx, { sessionId, memberId }: Actor): Claimant {
  if (sessionId === null) return { principal: `human:${memberId}`, memberId };
  const session = tx.sessions().get(sessionId);
  if (session === undefined) throw new Error('the session is gone');
  return { principal: `agent:${session.client}:${sessionId}`, memberId };
}

/** What every event about a lease says. */
export const leaseFacts = ({ id: leaseId, globs, fence, expiresAt }: Lease): LeaseEventData => ({
  leaseId,
  globs,
  fence,
  expiresAt,
});

type DecidedCall = Pick<
  EventData['tool.decided'],
  'callId' | 'callHash' | 'action' | 'paths' | 'destructive'
>;

/** What may need an approval in a call, in the order it is checked, and what each approval is for. */
export function guardsOf(
  { callId, callHash, action, paths, destructive }: DecidedCall,
  protectedGlobs: readonly RepoGlob[],
): { action: GuardedAction; subject: ApprovalSubject }[] {
  const guards: ReturnType<typeof guardsOf> = [];
  const guarded = action === 'read' ? [] : protectedPaths(paths ?? [], protectedGlobs);
  if (guarded.length > 0) {
    const subject = { actionClass: 'protected-path' as const, paths: guarded };
    guards.push({ action: { ...subject, callId }, subject });
  }
  if (destructive !== null) {
    guards.push({
      action: { actionClass: 'destructive', callId, callHash },
      subject: { actionClass: 'destructive', operation: destructive, paths },
    });
  }
  return guards;
}

/** Every approval, as a call with this hash sees it: another call with its id used none (D-112, 6). */
export const approvalsFor = (tx: ReadTx, callHash: SaltedHash) =>
  tx.approvals().map((stored) => ({
    ...stored,
    usedBy: stored.usedCallHash === callHash ? stored.usedBy : null,
  }));

export function useApproval(
  tx: WriteTx,
  by: { actor: Actor; context: RequestContext },
  approval: Approval,
  usedBy: Id,
  callHash: SaltedHash | null = null,
): void {
  tx.saveApproval({ ...approval, state: 'used' }, usedBy, callHash);
  record(tx, by, 'approval.used', { approvalId: approval.id });
}
