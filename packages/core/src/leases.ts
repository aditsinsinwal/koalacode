/**
 * KC-003. Leases: who may write to which paths, and the fence that proves it.
 *
 * Purity: types and constant lists only.
 * Reads: nothing.
 */
import type { Id, RepoGlob, Timestamp } from './ids.ts';
import type { Principal } from './principals.ts';

/**
 * - `live`: the holder may write.
 * - `pending`: nobody may write. The lease is kept for `reservedFor` until `expiresAt`.
 */
export const LEASE_STATES = ['live', 'pending'] as const;
export type LeaseState = (typeof LEASE_STATES)[number];

export interface Lease {
  id: Id;
  globs: RepoGlob[];
  state: LeaseState;
  /** The last holder, while the lease is pending. */
  holder: Principal;
  /** The person the holder acts for. */
  memberId: Id;
  /** Who may take a pending lease over. `null` while the lease is live. */
  reservedFor: Id | null;
  /** Goes up with every grant in the room, a takeover included. Renewing keeps it. */
  fence: number;
  taskId: Id | null;
  grantedAt: Timestamp;
  expiresAt: Timestamp;
}

/** What a holder shows with each write. */
export interface LeaseProof {
  leaseId: Id;
  fence: number;
}
