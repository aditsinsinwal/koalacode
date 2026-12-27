/**
 * KC-112. POST /v1/decide: checks one tool call with core's rules, and records the answer.
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import {
  type Actor,
  type Approval,
  type Claimant,
  checkApproval,
  checkCap,
  checkToolAction,
  checkWrite,
  type Failure,
  type GuardedAction,
  type Id,
  type Lease,
  protectedPaths,
  type ResponseOf,
  type Result,
} from '@koalacode/core';

import { record } from '../record.ts';
import { errorBody } from '../refusal.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

type DecideCall = Call<'POST /v1/decide'>;
type Answer = ResponseOf<'POST /v1/decide'>;

/** What an allowed call relies on. */
interface Grounds {
  leases: Pick<Lease, 'id' | 'expiresAt'>[];
  approvalId: Id | null;
  /** The approvals that this call is the first to use. */
  toUse: Approval[];
}

export const deny = (failure: Failure): Answer => ({
  decision: 'deny',
  error: errorBody(failure),
});

export function decide(call: DecideCall, tx: WriteTx): Answer {
  const { callId, callHash, toolName, action, paths, outsideRepo, destructive } = call.body;
  const judged = judge(call, tx);
  const { leases, approvalId, toUse }: Grounds = judged.ok
    ? judged.value
    : { leases: [], approvalId: null, toUse: [] };
  for (const approval of toUse) {
    tx.saveApproval({ ...approval, state: 'used' }, callId, callHash);
    record(tx, call, 'approval.used', { approvalId: approval.id });
  }
  record(tx, call, 'tool.decided', {
    callId,
    callHash,
    toolName,
    action,
    paths,
    outsideRepo,
    destructive,
    decision: judged.ok ? 'allow' : 'deny',
    code: judged.ok ? null : judged.code,
    leaseIds: leases.map(({ id }) => id),
    approvalId,
  });
  return judged.ok ? { decision: 'allow', leases, approvalId } : deny(judged);
}

/** The checks in the order of the contract. The first that fails is the answer. */
function judge(call: DecideCall, tx: WriteTx): Result<Grounds> {
  const { actor, body, member } = call;
  const role = checkToolAction(member.role, body.action);
  const cap = countOnce(call, tx, role.ok);
  if (!role.ok) return role;
  if (!cap.ok) return cap;

  const leases =
    body.action === 'write'
      ? checkWrite(tx.leaseTable(), claimantOf(tx, actor), body.paths ?? [], body.leases)
      : { ok: true as const, value: [] };
  if (!leases.ok) return leases;

  const approvals = checkApprovals(call, tx);
  if (!approvals.ok) return approvals;
  return { ok: true, value: { leases: leases.value, ...approvals.value } };
}

/** Counts a new call, unless only the cap refuses it. One refused for its role counts too (D-108). */
function countOnce({ body, member }: DecideCall, tx: WriteTx, roleAllows: boolean) {
  const counting = { memberId: member.id, callId: body.callId, callHash: body.callHash };
  const counted = tx.isCounted(counting);
  const used = tx.callsToday(member.id);
  const cap = checkCap(member.caps, 'toolCallsPerDay', { used, counted }, tx.now);
  if (!counted && (cap.ok || !roleAllows)) tx.countCall(counting);
  return cap;
}

/** A sub-agent writes with the leases of its session. */
function claimantOf(tx: ReadTx, { sessionId, memberId }: Actor): Claimant {
  if (sessionId === null) return { principal: `human:${memberId}`, memberId };
  const session = tx.sessions().get(sessionId);
  if (session === undefined) throw new Error('the session is gone');
  return { principal: `agent:${session.client}:${sessionId}`, memberId };
}

/** One approval for the protected paths, and one for what is destructive. */
function checkApprovals(
  { actor, body, member }: DecideCall,
  tx: ReadTx,
): Result<Omit<Grounds, 'leases'>> {
  const { callId, callHash, action, destructive } = body;
  const settings = tx.room()?.settings;
  if (settings === undefined) throw new Error('the room is gone');
  const paths = action === 'read' ? [] : protectedPaths(body.paths ?? [], settings.protectedPaths);
  const actions: GuardedAction[] = [];
  if (paths.length > 0) actions.push({ actionClass: 'protected-path', callId, paths });
  if (destructive !== null) actions.push({ actionClass: 'destructive', callId, callHash });

  const grounds: Omit<Grounds, 'leases'> = { approvalId: null, toUse: [] };
  if (actions.length === 0) return { ok: true, value: grounds };
  // Another call with the same id did not use it as this one (D-112, 6).
  const records = tx.approvals().map(({ approval, usedBy, usedCallHash }) => ({
    approval,
    usedBy: usedCallHash === callHash ? usedBy : null,
  }));
  const requester = { person: actor.onBehalfOf, role: member.role };
  for (const each of actions) {
    const checked = checkApproval(settings.approvalPolicy, each, requester, records, tx.now);
    if (!checked.ok) return checked;
    const { approvalId, firstUse } = checked.value;
    const found = records.find(({ approval }) => approval.id === approvalId);
    if (firstUse && found !== undefined) grounds.toUse.push(found.approval);
    // The destructive one comes last, and is the one that the answer names (D-106).
    grounds.approvalId = approvalId ?? grounds.approvalId;
  }
  return { ok: true, value: grounds };
}
