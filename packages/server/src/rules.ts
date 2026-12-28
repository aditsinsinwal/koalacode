/**
 * KC-113. KC-114. KC-119. KC-125. KC-126. What handlers share: who acts and claims, how a session ends, what is not over,
 * approvals, lists, and what an item says and names.
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import {
  type Actor,
  type ActorClaim,
  type AgentPrincipal,
  type Approval,
  type ApprovalSubject,
  type Authorship,
  type Claimant,
  canonicalJson,
  checkApproval,
  checkDecider,
  type EventData,
  expireApprovals,
  type GuardedAction,
  type Handoff,
  type Id,
  type KnownSession,
  type Lease,
  type LeaseChange,
  type LeaseEventData,
  LIMITS,
  type Member,
  type MemberSummary,
  type Nudge,
  type Page,
  protectedPaths,
  type RepoGlob,
  type RequestContext,
  type RoomSettings,
  redact,
  resolveActor,
  type SaltedHash,
} from '@koalacode/core';

import { record } from './record.ts';
import { need, refuseItem } from './refusal.ts';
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

/**
 * Whether the member asked for an approval or can decide it. An agent session sees what its person can
 * decide.
 */
export function concernsMember(tx: ReadTx, { id, role }: Member): (approval: Approval) => boolean {
  const { approvalPolicy } = settingsOf(tx);
  const members = tx.members();
  const decider = { principal: `human:${id}`, role } as const;
  return (approval) =>
    approval.onBehalfOf === decider.principal ||
    checkDecider(approvalPolicy, approval, decider, 'approved', members).ok;
}

/** What every event about a lease says. */
export const leaseFacts = ({ id: leaseId, globs, fence, expiresAt }: Lease): LeaseEventData => ({
  leaseId,
  globs,
  fence,
  expiresAt,
});

/**
 * Records what a change did to the leases it took globs from, and to those it ended (D-113, 7). The ids in
 * `takers` have an event of their own.
 */
export function recordGivers(
  tx: WriteTx,
  by: { actor: Actor; context: RequestContext },
  leases: readonly Lease[],
  { changed, ended }: LeaseChange,
  takers: ReadonlySet<Id>,
): void {
  const left = new Map(changed.map((lease) => [lease.id, lease]));
  for (const before of leases) {
    if (takers.has(before.id)) continue;
    const after = left.get(before.id);
    if (after !== undefined) record(tx, by, 'lease.renewed', leaseFacts(after));
    if (ended.includes(before.id)) record(tx, by, 'lease.released', leaseFacts(before));
  }
}

/** Those for this member that nobody has accepted, newest first. */
export const openHandoffs = (tx: ReadTx, memberId: Id): Handoff[] =>
  tx.memory.handoffs().filter(({ state, to }) => state === 'open' && to.memberId === memberId);

/** Those to this member, newest first. */
export const unreadNudges = (tx: ReadTx, memberId: Id): Nudge[] =>
  tx.memory.nudges().filter(({ toMemberId, readAt }) => toMemberId === memberId && readAt === null);

export const summaryOf = ({ id, name, role }: Member): MemberSummary => ({ id, name, role });

/** Refuses one that is unknown or forgotten. */
export function memberOf(tx: ReadTx, id: Id): Member {
  const member = tx.member(id);
  return member === null || member.state === 'forgotten' ? refuseItem() : member;
}

export const authorship = ({ actor }: { actor: Actor }, tx: ReadTx): Authorship => ({
  createdBy: actor.principal,
  onBehalfOf: actor.onBehalfOf,
  createdAt: tx.now,
});

/** What is stored of a text: redacted, and cut when that made it longer than its limit (D-115, 11). */
export const storedText = (text: string, limit: number): string =>
  Array.from(redact(text)).slice(0, limit).join('');

/** Everyone who joins sees it, so it is stored like any other text (D-117, 7). */
export const storedRoomName = (name: string): string => storedText(name, LIMITS.roomName);

/** The order of keys doesn't matter, but that of a list does. */
export const isSame = (one: unknown, other: unknown): boolean =>
  need(canonicalJson(one)) === need(canonicalJson(other));

/**
 * One page of a list. `visible` has only what the member can see, so a cursor that names anything else is
 * unknown. The cursor is the id of the last item on the page before. That item may have changed since,
 * so it is looked up before `keep` filters.
 */
export function pageOf<T extends { id: Id }>(
  visible: readonly T[],
  { cursor, limit = LIMITS.pageSize }: { cursor?: Id; limit?: number },
  keep: (item: T) => boolean = () => true,
): Page<T> {
  const last = visible.findIndex(({ id }) => id === cursor);
  if (cursor !== undefined && last === -1) refuseItem();
  const found = visible.slice(last + 1).filter(keep);
  const items = found.slice(0, limit);
  return { items, nextCursor: found.length > limit ? (items.at(-1)?.id ?? null) : null };
}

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

/**
 * Refuses a lease break or role change that lacks its approval. Otherwise uses the approval up and returns its
 * id, or `null` when none is needed.
 */
export function useApprovalFor(
  tx: WriteTx,
  by: { actor: Actor; member: Member; context: RequestContext },
  action: Extract<GuardedAction, { actionClass: 'lease-break' | 'role-change' }>,
  named: Id | undefined,
): Id | null {
  // Of the approved ones, only the one that was sent counts.
  const records = tx
    .approvals()
    .filter(({ approval: { id, state } }) => (named ?? id) === id || state !== 'approved');
  const requester = { person: by.actor.onBehalfOf, role: by.member.role };
  const { approvalPolicy } = settingsOf(tx);
  const { approvalId } = need(checkApproval(approvalPolicy, action, requester, records, tx.now));
  const found = records.find(({ approval }) => approval.id === approvalId);
  const usedBy = action.actionClass === 'lease-break' ? action.leaseId : action.memberId;
  if (found !== undefined) useApproval(tx, by, found.approval, usedBy);
  return approvalId;
}
