/**
 * KC-113. KC-114. What handlers share: who acts and claims, how a session ends, what is not over, and approvals.
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import {
  type Actor,
  type ActorClaim,
  type AgentPrincipal,
  type Approval,
  type ApprovalSubject,
  type Claimant,
  type EventData,
  expireApprovals,
  type GuardedAction,
  type Id,
  type KnownSession,
  type Lease,
  type LeaseEventData,
  protectedPaths,
  type RepoGlob,
  type RequestContext,
  type RoomSettings,
  resolveActor,
  type SaltedHash,
} from '@koalacode/core';

import { record } from './record.ts';
import { need } from './refusal.ts';
import type { ReadTx, WriteTx } from './store/store.ts';

export function settingsOf(tx: ReadTx): RoomSettings {
  const room = tx.room();
  if (room === null) throw new Error('the room is gone');
  return room.settings;
}

/** Refuses an actor that can't be resolved. Reads only what the claim names. */
export function actorOf(
  tx: ReadTx,
  claim: ActorClaim,
  options: { allowEnded?: boolean } = {},
): Actor {
  const { sessionId, subagentId } = claim;
  const session = sessionId === null ? null : tx.session(sessionId);
  const chain = subagentId === null ? [] : tx.subagentChain(subagentId);
  const known = {
    sessions: new Map(session === null ? [] : [[session.sessionId, session]]),
    subagents: new Map(chain.map((each) => [each.subagentId, each])),
  };
  return need(resolveActor(claim, known, options));
}

export const agentOf = ({
  client,
  sessionId,
}: Pick<KnownSession, 'client' | 'sessionId'>): AgentPrincipal => `agent:${client}:${sessionId}`;

/** Records as this session, whoever sent the request (D-114, 7). */
export function asSession(
  tx: ReadTx,
  { sessionId, memberId, client }: KnownSession,
  context: RequestContext,
  model: string = 'unknown',
): { actor: Actor; context: RequestContext } {
  const actor = actorOf(tx, { memberId, sessionId, subagentId: null }, { allowEnded: true });
  return { actor, context: { ...context, client, model } };
}

export function endSession(tx: WriteTx, by: ReturnType<typeof asSession>, sessionId: Id): void {
  tx.endSession(sessionId);
  record(tx, by, 'session.ended', { sessionId });
}

/** A sub-agent uses the leases of its session. */
export function claimantOf(tx: ReadTx, { sessionId, memberId }: Actor): Claimant {
  if (sessionId === null) return { principal: `human:${memberId}`, memberId };
  const session = tx.session(sessionId);
  if (session === null) throw new Error('the session is gone');
  return { principal: agentOf(session), memberId };
}

/** Live and pending ones, without those that ran out. */
export const currentLeases = (tx: ReadTx): Lease[] =>
  tx.leaseTable().leases.filter(({ expiresAt }) => expiresAt > tx.now);

/** Oldest first. One that ran out says so, even when no change has ended it yet. */
export function currentApprovals(tx: ReadTx): Approval[] {
  const stored = tx.approvals().map(({ approval }) => approval);
  const expired = new Map(need(expireApprovals(stored, tx.now)).map((each) => [each.id, each]));
  return stored.map((approval) => expired.get(approval.id) ?? approval);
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
