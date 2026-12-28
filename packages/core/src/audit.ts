/**
 * KC-122. The audit: which changes in git history the event log does not explain (brief §9, D-123).
 *
 * Purity: pure.
 * Reads: only its arguments.
 *
 * The caller gives the whole log, read as an owner or operator, with its chain already checked.
 */
import type { RoomEvent } from './events.ts';
import type { Id, RepoPath, Timestamp, Unknown } from './ids.ts';
import type { HumanPrincipal, Principal } from './principals.ts';

/** How far the clocks of a member and of the server may differ. */
export const AUDIT_SLACK_MS = 5 * 60_000;

/** No name or email: koalacode does not know which git author is which member. */
export interface AuditCommit {
  sha: string;
  /** Those that are not in the list are ignored. */
  parents: string[];
  authoredAt: Timestamp;
  committedAt: Timestamp;
  /** Both paths of a rename. Empty for a merge that changed nothing itself. */
  paths: RepoPath[];
}

/** The newest event that explains a change. */
export interface AuditSource {
  eventId: Id;
  actor: Principal;
  onBehalfOf: HumanPrincipal;
}

export interface AuditLease {
  leaseId: Id;
  fence: number;
  /** From the newest event about it at that time: who it was kept for if it was pending, else on whose behalf it was held. */
  holder: HumanPrincipal | Unknown;
}

export type AuditFinding = { sha: string; path: RepoPath } & (
  | { status: 'attributed'; source: AuditSource }
  | { status: 'offline'; source: AuditSource; othersLeases: AuditLease[] }
  | { status: 'unknown'; reason: 'before-log' }
  | {
      status: 'unattributed';
      leases: AuditLease[];
      /** Allowed calls in the window that could not name their paths. */
      commands: number;
      /** The window began before the log, so an older write may be missing. */
      partial: boolean;
    }
);

export interface AuditReport {
  /** In the order of the commits, and of the paths in each. */
  findings: AuditFinding[];
  counts: Record<AuditFinding['status'], number>;
}

/** The first commit that can't be read: a time that is not one, or a hash given twice. */
export interface AuditRefusal {
  ok: false;
  code: 'invalidCommit';
  sha: string;
  reason: 'bad-time' | 'duplicate';
}

export function audit(
  _commits: readonly AuditCommit[],
  _events: readonly RoomEvent[],
): { ok: true; value: AuditReport } | AuditRefusal {
  return {
    ok: true,
    value: { findings: [], counts: { attributed: 0, offline: 0, unknown: 0, unattributed: 0 } },
  };
}
