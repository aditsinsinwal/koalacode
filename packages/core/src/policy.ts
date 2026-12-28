/**
 * KC-105. KC-130. The approval policy: what needs an approval, which one counts, and who may decide it.
 *
 * Purity: pure.
 * Reads: only its arguments. The caller passes the time as `now`.
 *
 * `docs/decisions/D-106-approvals.md` has the reasons. Timestamps all have one fixed form, so they
 * are compared as text.
 */
import { LIMITS, type StatusResponse } from './api.ts';
import type { Approval, ApprovalPolicy, ApprovalSubject } from './approvals.ts';
import type { ErrorParams, Failure } from './errors.ts';
import type { Id, RepoPath, SaltedHash, Timestamp } from './ids.ts';
import type { HumanPrincipal, Principal, Role } from './principals.ts';
import type { Result } from './result.ts';
import type { Member } from './settings.ts';
import { parseTime } from './time.ts';

/** One thing that may need an approval. */
export type GuardedAction =
  | { actionClass: 'destructive'; callId: Id; callHash: SaltedHash }
  /** `paths` are the call's paths that match a protected glob. The caller finds them. */
  | { actionClass: 'protected-path'; callId: Id; paths: readonly RepoPath[] }
  | { actionClass: 'lease-break'; leaseId: Id }
  | { actionClass: 'role-change'; memberId: Id; role: Role };

/** The person an action is for, and their role now. */
export interface Requester {
  person: HumanPrincipal;
  role: Role;
}

/** An approval, and the call that used it, if any. */
export interface ApprovalRecord {
  approval: Approval;
  usedBy: Id | null;
}

export interface ApprovalInput {
  /** The id of the approval, if a new one is made. */
  id: Id;
  subject: ApprovalSubject;
  callHash: SaltedHash | null;
  requestedBy: Principal;
  onBehalfOf: HumanPrincipal;
}

/** What an approval has to match. Every `GuardedAction` is one. */
type Target =
  | { actionClass: 'destructive'; callHash: SaltedHash | null }
  | { actionClass: 'protected-path'; paths: readonly RepoPath[] }
  | { actionClass: 'lease-break'; leaseId: Id }
  | { actionClass: 'role-change'; memberId: Id; role: Role };

const HOUR_MS = 3_600_000;

function badNow(): { ok: false } & Failure<'invalidInput'> {
  return { ok: false, code: 'invalidInput', params: { field: 'now', problem: 'bad-format' } };
}

/** Compares by code unit, so the order is the same on every machine. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Whether an approval, in whatever state, is for this target and this person. */
function covers({ subject, callHash, onBehalfOf }: Approval, target: Target, person: Principal) {
  if (onBehalfOf !== person) return false;
  switch (target.actionClass) {
    case 'destructive':
      return (
        subject.actionClass === 'destructive' && callHash !== null && callHash === target.callHash
      );
    case 'protected-path':
      return (
        subject.actionClass === 'protected-path' &&
        target.paths.length > 0 &&
        target.paths.every((path) => subject.paths.includes(path))
      );
    case 'lease-break':
      return subject.actionClass === 'lease-break' && subject.leaseId === target.leaseId;
    case 'role-change':
      return (
        subject.actionClass === 'role-change' &&
        subject.memberId === target.memberId &&
        subject.role === target.role
      );
  }
}

/** Whether the approval's 24 hours are over. */
function isOver(approval: Approval, now: Timestamp): boolean {
  return approval.expiresAt <= now;
}

/** The one to use when several would do: the first to expire, then the smallest id. */
function choose(approvals: readonly Approval[]): Approval | undefined {
  return approvals.toSorted(
    (a, b) => compareText(a.expiresAt, b.expiresAt) || compareText(a.id, b.id),
  )[0];
}

/** Why none of these approvals counts, judged by the newest. Call it only when none does. */
function whyNot(approvals: readonly Approval[]): ErrorParams['approvalRequired']['previous'] {
  const newest = approvals.toSorted(
    (a, b) => compareText(b.requestedAt, a.requestedAt) || compareText(b.id, a.id),
  )[0];
  if (newest === undefined) return 'none';
  // One that is still pending or approved has run out, or it would have counted.
  return newest.state === 'denied' || newest.state === 'used' ? newest.state : 'expired';
}

/**
 * Whether an action may go ahead, and on which approval. `approvalId` is `null` when it needs none.
 * On `firstUse`, the caller marks the approval as used once the whole call is allowed.
 */
export function checkApproval(
  policy: ApprovalPolicy,
  action: GuardedAction,
  requester: Requester,
  records: readonly ApprovalRecord[],
  now: Timestamp,
): Result<
  { approvalId: Id | null; firstUse: boolean },
  Failure<'protectedPath' | 'approvalRequired' | 'approvalPending' | 'invalidInput'>
> {
  if (parseTime(now) === null) return badNow();

  const { actionClass } = action;
  const rule = policy[actionClass];
  const nothingProtected = actionClass === 'protected-path' && action.paths.length === 0;
  if (nothingProtected || !rule.requiredFor.includes(requester.role)) {
    return { ok: true, value: { approvalId: null, firstUse: false } };
  }

  const callId = 'callId' in action ? action.callId : null;
  const covering = records.filter(({ approval }) => covers(approval, action, requester.person));
  const live = covering.filter(({ approval }) => !isOver(approval, now));
  const pick = (state: Approval['state'], from = live) =>
    choose(from.map(({ approval }) => approval).filter((approval) => approval.state === state));

  const usedByThisCall = live.filter(({ usedBy }) => callId !== null && usedBy === callId);
  const used = pick('used', usedByThisCall);
  if (used) return { ok: true, value: { approvalId: used.id, firstUse: false } };

  const approved = pick('approved');
  if (approved) return { ok: true, value: { approvalId: approved.id, firstUse: true } };

  const approvers = [...rule.approvers];
  const pending = pick('pending');
  if (pending) {
    const { id: approvalId, expiresAt } = pending;
    const params = { approvalId, actionClass, approvers, expiresAt };
    return { ok: false, code: 'approvalPending', params };
  }
  if (action.actionClass === 'protected-path') {
    const params = { paths: [...action.paths], approvers, callId };
    return { ok: false, code: 'protectedPath', params };
  }
  const previous = whyNot(covering.map(({ approval }) => approval));
  return {
    ok: false,
    code: 'approvalRequired',
    params: { actionClass, approvers, previous, callId },
  };
}

/** The pending approval that already covers this request, or else a new one. */
export function requestApproval(
  input: ApprovalInput,
  existing: readonly Approval[],
  now: Timestamp,
): Result<{ approval: Approval; created: boolean }, Failure<'invalidInput'>> {
  const nowMs = parseTime(now);
  if (nowMs === null) return badNow();

  const { id, subject, requestedBy, onBehalfOf } = input;
  const callHash = subject.actionClass === 'destructive' ? input.callHash : null;
  const target: Target =
    subject.actionClass === 'destructive' ? { actionClass: 'destructive', callHash } : subject;
  const pending = choose(
    existing.filter(
      (approval) =>
        approval.state === 'pending' &&
        !isOver(approval, now) &&
        covers(approval, target, onBehalfOf),
    ),
  );
  if (pending) return { ok: true, value: { approval: pending, created: false } };

  const approval: Approval = {
    id,
    subject,
    callHash,
    state: 'pending',
    requestedBy,
    onBehalfOf,
    requestedAt: now,
    expiresAt: new Date(nowMs + LIMITS.approvalHours * HOUR_MS).toISOString(),
    decidedBy: null,
    decidedAt: null,
    soleHumanSelfApproval: false,
  };
  return { ok: true, value: { approval, created: true } };
}

/** Whether this person may decide this approval. It does not check that it is still open. */
export function checkDecider(
  policy: ApprovalPolicy,
  approval: Approval,
  decider: { principal: Principal; role: Role },
  decision: 'approved' | 'denied',
  members: readonly Pick<Member, 'id' | 'role' | 'state'>[],
): Result<{ soleHumanSelfApproval: boolean }, Failure<'roleDenied'>> {
  const { principal, role } = decider;
  if (!principal.startsWith('human:')) {
    return { ok: false, code: 'roleDenied', params: { reason: 'person-only' } };
  }

  if (approval.onBehalfOf === principal) {
    return checkOwnRequest(decider, decision, members);
  }

  // A viewer never decides, even if the policy lists them.
  const { approvers } = policy[approval.subject.actionClass];
  const needs: Role[] = approvers.filter((each) => each !== 'viewer');
  if (!needs.includes(role)) {
    return { ok: false, code: 'roleDenied', params: { reason: 'role', role, needs } };
  }
  return { ok: true, value: { soleHumanSelfApproval: false } };
}

/** Nobody decides their own request, unless they are the only active member. */
function checkOwnRequest(
  { principal, role }: { principal: Principal; role: Role },
  decision: 'approved' | 'denied',
  members: readonly Pick<Member, 'id' | 'state'>[],
): Result<{ soleHumanSelfApproval: boolean }, Failure<'roleDenied'>> {
  const active = members.filter(({ state }) => state === 'active');
  const alone = active.length === 1 && `human:${active[0]?.id}` === principal;
  if (!alone || role === 'viewer') {
    return { ok: false, code: 'roleDenied', params: { reason: 'own-request' } };
  }
  return { ok: true, value: { soleHumanSelfApproval: decision === 'approved' } };
}

/**
 * The approvals in a member's status that they may decide themselves. The others are their own requests:
 * a status has only those and what the policy lets the member decide.
 */
export function decidableIn({
  me,
  members,
  approvals,
}: Pick<StatusResponse, 'me' | 'members' | 'approvals'>): Approval[] {
  const decider = { principal: `human:${me.id}`, role: me.role } as const;
  // A status names only the active members.
  const active = members.map(({ id }) => ({ id, state: 'active' as const }));
  const mayDecideOwn = checkOwnRequest(decider, 'approved', active).ok;
  return approvals.filter(({ onBehalfOf }) => onBehalfOf !== decider.principal || mayDecideOwn);
}

/** Copies, marked `expired`, of the approvals that have run out. The others are left out. */
export function expireApprovals(
  approvals: readonly Approval[],
  now: Timestamp,
): Result<Approval[], Failure<'invalidInput'>> {
  if (parseTime(now) === null) return badNow();
  const expired = approvals
    .filter(({ state }) => state === 'pending' || state === 'approved')
    .filter((approval) => isOver(approval, now))
    .map((approval): Approval => ({ ...approval, state: 'expired' }));
  return { ok: true, value: expired };
}
