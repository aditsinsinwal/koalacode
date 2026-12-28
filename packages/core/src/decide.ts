/**
 * KC-127. The one rule for a tool call: may it go ahead, on what grounds, and does it count (D-120).
 *
 * Purity: pure. The caller passes the time.
 * Reads: only its arguments.
 */
import type { DecideRequest } from './api.ts';
import type { Approval, ApprovalSubject } from './approvals.ts';
import { type Claimant, checkWrite, type LeaseTable } from './arbiter.ts';
import { checkCap } from './caps.ts';
import { checkToolAction } from './gate.ts';
import { protectedPaths } from './glob.ts';
import type { Id, RepoGlob, SaltedHash, Timestamp } from './ids.ts';
import type { Lease } from './leases.ts';
import { type ApprovalRecord, checkApproval, type GuardedAction } from './policy.ts';
import type { Result } from './result.ts';
import type { Member, RoomSettings } from './settings.ts';

export interface StoredApproval extends ApprovalRecord {
  /** The hash of the call that used it. Missing or `null` when none did, or when it is not known. */
  usedCallHash?: SaltedHash | null;
}

export interface DecideInput {
  /** Already validated. */
  call: DecideRequest;
  member: Pick<Member, 'id' | 'role' | 'caps'>;
  claimant: Claimant;
  settings: Pick<RoomSettings, 'protectedPaths' | 'approvalPolicy'>;
  /** Only a write needs it. For another call it may be empty. */
  leaseTable: LeaseTable;
  approvals: readonly StoredApproval[];
  /** The member's calls today without this one, and whether this one counted before, on any day. */
  usage: { used: number; counted: boolean };
  now: Timestamp;
}

/** What an allowed call relies on. */
export interface CallGrounds {
  leases: Pick<Lease, 'id' | 'expiresAt'>[];
  approvalId: Id | null;
}

/** The answer, and what the store must write with it. */
export interface CallDecision {
  answer: Result<CallGrounds>;
  /** The approvals that this call is the first to use. None when it is refused. */
  approvalsToUse: Approval[];
  counts: boolean;
}

type Approved = Pick<CallGrounds, 'approvalId'> & Pick<CallDecision, 'approvalsToUse'>;

/** Checks the role, the cap, the leases and the approvals. The first that fails is the answer. */
export function decideCall(input: DecideInput): CallDecision {
  const { call, member, usage, now } = input;
  const role = checkToolAction(member.role, call.action);
  const cap = checkCap(member.caps, 'toolCallsPerDay', usage, now);
  // A call that only the cap refuses does not count. One refused for its role does (D-108, 2).
  const counts = !usage.counted && (cap.ok || !role.ok);
  const refuse = (answer: CallDecision['answer']) => ({ answer, approvalsToUse: [], counts });
  if (!role.ok) return refuse(role);
  if (!cap.ok) return refuse(cap);

  const leases = checkLeases(input);
  if (!leases.ok) return refuse(leases);
  const approved = checkApprovals(input);
  if (!approved.ok) return refuse(approved);

  const { approvalId, approvalsToUse } = approved.value;
  return {
    answer: { ok: true, value: { leases: leases.value, approvalId } },
    approvalsToUse,
    counts,
  };
}

/** Only a write needs leases. */
function checkLeases({ call, claimant, leaseTable }: DecideInput): Result<CallGrounds['leases']> {
  return call.action === 'write'
    ? checkWrite(leaseTable, claimant, call.paths ?? [], call.leases)
    : { ok: true, value: [] };
}

/** One approval for the protected paths, and one for what is destructive. */
function checkApprovals({ call, member, settings, approvals, now }: DecideInput): Result<Approved> {
  const requester = { person: `human:${member.id}` as const, role: member.role };
  const records = approvalsFor(approvals, call.callHash);
  const approved: Approved = { approvalId: null, approvalsToUse: [] };
  for (const { action } of guardsOf(call, settings.protectedPaths)) {
    const checked = checkApproval(settings.approvalPolicy, action, requester, records, now);
    if (!checked.ok) return checked;
    const { approvalId, firstUse } = checked.value;
    const found = records.find(({ approval }) => approval.id === approvalId);
    if (firstUse && found !== undefined) approved.approvalsToUse.push(found.approval);
    // The destructive one comes last, and is the one that the answer names (D-106).
    approved.approvalId = approvalId ?? approved.approvalId;
  }
  return { ok: true, value: approved };
}

/** What may need an approval in a call, in the order it is checked, and what each approval is for. */
export function guardsOf(
  {
    callId,
    callHash,
    action,
    paths,
    destructive,
  }: Pick<DecideRequest, 'callId' | 'callHash' | 'action' | 'paths' | 'destructive'>,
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
export const approvalsFor = (
  approvals: readonly StoredApproval[],
  callHash: SaltedHash,
): ApprovalRecord[] =>
  approvals.map((stored) => ({
    approval: stored.approval,
    usedBy: stored.usedCallHash === callHash ? stored.usedBy : null,
  }));
