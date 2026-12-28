/**
 * KC-003. Room settings, chosen by the owner.
 *
 * Purity: types and constant lists only.
 * Reads: nothing.
 */
import type { ApprovalPolicy, ProtectedPaths } from './approvals.ts';
import type { Id, Timestamp } from './ids.ts';
import type { Role } from './principals.ts';

/**
 * What a client does when the server cannot be reached.
 *
 * - `closed`: deny everything.
 * - `open-reads`: allow reads, deny edits and commands.
 * - `open`: allow everything, and log it locally to sync later.
 */
export const FAIL_MODES = ['closed', 'open-reads', 'open'] as const;
export type FailMode = (typeof FAIL_MODES)[number];

/** The choices `koala init` lists, besides a custom number and "keep until I delete it". */
export const RETENTION_DAY_CHOICES = [7, 30, 90, 180, 365] as const;

export type Retention = { keep: 'days'; days: number } | { keep: 'until-deleted' };

/** Both are required when a room is created. Neither has a default. */
export interface RetentionSettings {
  events: Retention;
  /** Decisions, tasks, handoffs, and nudges, also open ones. The current goal always stays. */
  content: Retention;
}

export interface RoomSettings {
  roomName: string;
  failMode: FailMode;
  retention: RetentionSettings;
  protectedPaths: ProtectedPaths;
  approvalPolicy: ApprovalPolicy;
  /** The most tokens a brief may use, estimated as characters divided by 4. */
  briefTokenBudget: number;
}

/** Counted per day, from 00:00 UTC. `null` means no cap. */
export interface UsageCaps {
  toolCallsPerDay: number | null;
  approvalsPerDay: number | null;
}

/** What every member can see about another member. */
export interface MemberSummary {
  id: Id;
  /**
   * 1 to 32 characters from `a-z 0-9 -`, unique in the room. After `koala forget`, a tombstone such
   * as `forgotten-3`.
   */
  name: string;
  role: Role;
}

export const MEMBER_STATES = ['invited', 'active', 'forgotten'] as const;
export type MemberState = (typeof MEMBER_STATES)[number];

/** What the owner can see about a member. */
export interface Member extends MemberSummary {
  state: MemberState;
  caps: UsageCaps;
  joinedAt: Timestamp | null;
}

/** What `koala init` suggests. Retention is missing on purpose: the owner has to choose it. */
export const SUGGESTED_SETTINGS: Omit<RoomSettings, 'roomName' | 'retention'> = {
  failMode: 'open-reads',
  protectedPaths: [
    '.github/**',
    '.koalacode/**',
    '**/package-lock.json',
    '**/pnpm-lock.yaml',
    '**/yarn.lock',
  ],
  approvalPolicy: {
    destructive: {
      requiredFor: ['owner', 'operator', 'contributor'],
      approvers: ['owner', 'operator', 'contributor'],
    },
    'protected-path': {
      requiredFor: ['operator', 'contributor'],
      approvers: ['owner', 'operator'],
    },
    'lease-break': { requiredFor: [], approvers: ['owner', 'operator'] },
    'role-change': { requiredFor: [], approvers: ['owner'] },
  },
  briefTokenBudget: 1500,
};
