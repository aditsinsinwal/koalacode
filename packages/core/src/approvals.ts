/**
 * KC-003. Approvals: which actions wait for a person, and who may say yes.
 *
 * Purity: types and constant lists only.
 * Reads: nothing.
 */
import type { Id, RepoGlob, RepoPath, SaltedHash, Timestamp } from './ids.ts';
import type { HumanPrincipal, Principal, Role } from './principals.ts';

export const ACTION_CLASSES = [
  'destructive',
  'protected-path',
  'lease-break',
  'role-change',
] as const;
export type ActionClass = (typeof ACTION_CLASSES)[number];

/** What a destructive action does. The command itself is never sent. */
export const DESTRUCTIVE_OPERATIONS = [
  'delete-files',
  'recursive-delete',
  'force-push',
  'history-rewrite',
] as const;
export type DestructiveOperation = (typeof DESTRUCTIVE_OPERATIONS)[number];

/** What an approval covers. It has no free text, so no tool input can end up in it. */
export type ApprovalSubject =
  | {
      actionClass: 'destructive';
      operation: DestructiveOperation;
      /** `null` when the client could not tell which paths are affected. */
      paths: RepoPath[] | null;
    }
  | { actionClass: 'protected-path'; paths: RepoPath[] }
  | { actionClass: 'lease-break'; leaseId: Id }
  | { actionClass: 'role-change'; memberId: Id; role: Role };

export const APPROVAL_STATES = ['pending', 'approved', 'denied', 'expired', 'used'] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

export interface Approval {
  id: Id;
  subject: ApprovalSubject;
  /**
   * Ties a `destructive` approval to one exact tool call. `null` for the other classes: a
   * `protected-path` approval covers one write to its paths, whatever the write contains.
   */
  callHash: SaltedHash | null;
  state: ApprovalState;
  requestedBy: Principal;
  onBehalfOf: HumanPrincipal;
  requestedAt: Timestamp;
  expiresAt: Timestamp;
  /** Only a person decides, never an agent. */
  decidedBy: HumanPrincipal | null;
  decidedAt: Timestamp | null;
  /** True when the requester approved it as the only active member of the room (D-106). */
  soleHumanSelfApproval: boolean;
}

export interface ApprovalRule {
  /** Members with these roles need an approval first. Empty means nobody does. */
  requiredFor: Role[];
  /** Members with these roles may approve. */
  approvers: Role[];
}

export type ApprovalPolicy = Record<ActionClass, ApprovalRule>;

/** Paths that need a `protected-path` approval before anyone in `requiredFor` edits them. */
export type ProtectedPaths = RepoGlob[];
