/**
 * KC-003. Every error code, and the parameters its message is built from.
 *
 * Purity: types and constant lists only.
 * Reads: nothing.
 *
 * Codes are stable. Clients branch on `code` and nothing else. `messages.ts` has the wording.
 */
import type { ActionClass, ApprovalState } from './approvals.ts';
import type { Id, RepoGlob, RepoPath, Timestamp } from './ids.ts';
import type { AgentClient, Role } from './principals.ts';
import type { FailMode } from './settings.ts';

export interface ErrorParams {
  /**
   * - `person-only`: an agent may not do this, whatever its member's role.
   * - `own-request`: nobody approves their own request, unless they are alone in the room.
   */
  roleDenied:
    | { reason: 'role'; role: Role; needs: Role[] }
    | { reason: 'person-only' }
    | { reason: 'own-request' };
  leaseRequired: { paths: RepoPath[] };
  leaseConflict: {
    globs: RepoGlob[];
    holderName: string;
    /** `null` when the person claimed it themselves, or while it is pending for them. */
    holderClient: AgentClient | null;
    expiresAt: Timestamp;
  };
  staleFence: { leaseId: Id; presented: number };
  /** Needs a `protected-path` approval, and none is pending or can still be used. */
  protectedPath: { paths: RepoPath[]; approvers: Role[]; callId: Id | null };
  approvalRequired: {
    actionClass: ActionClass;
    approvers: Role[];
    /** Why no earlier approval counts. `none`: there wasn't one. */
    previous: 'none' | Extract<ApprovalState, 'denied' | 'expired' | 'used'>;
    /** Send this to `POST /v1/approvals`. `null` when the action is not a tool call. */
    callId: Id | null;
  };
  approvalPending: {
    approvalId: Id;
    actionClass: ActionClass;
    approvers: Role[];
    expiresAt: Timestamp;
  };
  capReached: { cap: 'toolCallsPerDay' | 'approvalsPerDay'; limit: number; resetsAt: Timestamp };
  principalUnresolved: {
    reason: 'unknown-session' | 'session-ended' | 'unknown-subagent' | 'cycle' | 'too-deep';
  };
  /** Usually built by the client. The server sends `server-error` when it fails itself. */
  roomUnreachable: {
    reason: 'no-connection' | 'timeout' | 'server-error';
    failMode: FailMode | null;
  };
  invalidInput: { field: string | null; problem: InputProblem };
  tokenInvalid: {
    reason: 'missing' | 'unknown' | 'expired' | 'revoked' | 'invite-invalid' | 'setup-invalid';
  };
  rateLimited: { retryAfterSeconds: number };
  versionMismatch: {
    serverVersion: string;
    requestVersion: string | null;
    /** Which side is too old. */
    upgrade: 'client' | 'server';
  };
  notFound: { what: 'endpoint' | 'item' };
  alreadyClaimed: { taskId: Id; assigneeName: string };
  alreadyDecided: { what: 'approval' | 'handoff' };
}

export type InputProblem =
  | 'not-json'
  | 'missing'
  | 'unknown-field'
  | 'wrong-type'
  | 'bad-format'
  | 'not-allowed'
  | 'too-long'
  | 'too-many'
  | 'too-large'
  | 'name-taken'
  | 'last-owner'
  | 'room-exists';

export type ErrorCode = keyof ErrorParams;

/** The code and its parameters, before any wording. */
export type Failure<C extends ErrorCode = ErrorCode> = {
  [P in C]: { code: P; params: ErrorParams[P] };
}[C];

/** The HTTP status for each code. Every code appears exactly once. */
export const HTTP_STATUS = {
  roleDenied: 403,
  leaseRequired: 409,
  leaseConflict: 409,
  staleFence: 409,
  protectedPath: 403,
  approvalRequired: 403,
  approvalPending: 403,
  capReached: 429,
  principalUnresolved: 403,
  roomUnreachable: 503,
  invalidInput: 400,
  tokenInvalid: 401,
  rateLimited: 429,
  versionMismatch: 426,
  notFound: 404,
  alreadyClaimed: 409,
  alreadyDecided: 409,
} as const satisfies Record<ErrorCode, number>;

export const ERROR_CODES = Object.keys(HTTP_STATUS) as ErrorCode[];
