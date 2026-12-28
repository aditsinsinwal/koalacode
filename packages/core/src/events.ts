/**
 * KC-003. The attribution envelope and every kind of event.
 *
 * Purity: types and constant lists only.
 * Reads: nothing.
 *
 * Events hold ids, counts, timings, hashes, codes and paths. They never hold prompt text, tool input
 * or output, file contents, or text a member wrote (brief §10).
 */
import type { ApprovalState, ApprovalSubject, DestructiveOperation } from './approvals.ts';
import type { ErrorCode } from './errors.ts';
import type { Id, RepoGlob, RepoPath, SaltedHash, Timestamp, Unknown } from './ids.ts';
import type { AgentClient, EventClient, HumanPrincipal, Principal, Role } from './principals.ts';
import type { RetentionSettings, RoomSettings } from './settings.ts';

/**
 * - `shared`: every member with a role can see it.
 * - `private`: only its member, the person it is addressed to, owners and operators. Lease and
 *   approval events are the exception: every member can see them on this channel too (D-105).
 */
export const CHANNELS = ['shared', 'private'] as const;
export type Channel = (typeof CHANNELS)[number];

/** Field names are the brief's (§3). `data` uses camelCase, like the rest of the API. */
export interface Envelope {
  event_id: Id;
  actor_id: Principal;
  /** Always a person. For `system` events, the person whose action or setting caused them. */
  on_behalf_of: HumanPrincipal;
  /** The event that led to this one. `null` when there is none. */
  causation_id: Id | null;
  /** One per user prompt, or one per command when a person uses the CLI or dashboard. */
  correlation_id: Id | Unknown;
  client: EventClient;
  model: string | Unknown;
  channel: Channel;
  /** When the server recorded it, by the server's clock. */
  ts: Timestamp;
  /** The hash of the event before it. `null` only for a room's first event. */
  prev_hash: string | null;
  hash: string;
}

/** What a tool call does to the repository. */
export const TOOL_ACTIONS = ['read', 'write', 'execute'] as const;
export type ToolAction = (typeof TOOL_ACTIONS)[number];

/** The `data` of each event kind. */
export interface EventData {
  'room.created': { roomId: Id };
  /** Names the settings that changed, not their values. */
  'settings.changed': { changed: (keyof RoomSettings)[] };
  'member.invited': { memberId: Id; role: Role };
  'member.joined': { memberId: Id; role: Role };
  'member.changed': { memberId: Id; changed: ('name' | 'caps')[] };
  'member.role-changed': { memberId: Id; from: Role; to: Role; approvalId: Id | null };
  'member.revoked': { memberId: Id; tokensRevoked: number };
  'member.forgotten': { memberId: Id; itemsDeleted: number };

  'session.started': { sessionId: Id; client: AgentClient; resumed: boolean };
  'session.ended': { sessionId: Id };
  'subagent.started': { sessionId: Id; subagentId: Id; parentSubagentId: Id | null };
  'subagent.ended': { sessionId: Id; subagentId: Id };

  'prompt.submitted': { promptHash: SaltedHash; characters: number };
  'turn.ended': Record<string, never>;

  'tool.decided': {
    callId: Id;
    callHash: SaltedHash;
    toolName: string;
    action: ToolAction;
    paths: RepoPath[] | null;
    outsideRepo: boolean;
    destructive: DestructiveOperation | null;
    decision: 'allow' | 'deny';
    /** Why it was denied. `null` when allowed. */
    code: ErrorCode | null;
    leaseIds: Id[];
    approvalId: Id | null;
  };
  'tool.completed': ToolOutcome;
  'tool.failed': ToolOutcome;

  'lease.granted': LeaseEventData;
  'lease.renewed': LeaseEventData;
  'lease.released': LeaseEventData;
  /** Kept for `reservedFor` by a handoff, a session ending, or a claim made outside a session. */
  'lease.pending': LeaseEventData & { reservedFor: Id };
  'lease.taken-over': LeaseEventData & { from: Principal };
  'lease.expired': LeaseEventData;
  'lease.broken': LeaseEventData & { approvalId: Id | null };

  'approval.requested': { approvalId: Id; subject: ApprovalSubject; expiresAt: Timestamp };
  'approval.decided': {
    approvalId: Id;
    state: Extract<ApprovalState, 'approved' | 'denied'>;
    soleHumanSelfApproval: boolean;
  };
  'approval.expired': { approvalId: Id };
  'approval.used': { approvalId: Id };

  'goal.set': { characters: number };
  'decision.recorded': { decisionId: Id; supersedes: Id | null };
  'task.created': { taskId: Id; assigneeId: Id | null };
  'task.changed': {
    taskId: Id;
    changed: ('title' | 'text' | 'state' | 'assigneeId' | 'globs' | 'branch')[];
    assigneeId: Id | null;
  };
  'handoff.posted': { handoffId: Id; toMemberId: Id; toClient: AgentClient | null; leaseIds: Id[] };
  'handoff.accepted': { handoffId: Id; leaseIds: Id[] };
  'nudge.sent': { nudgeId: Id; toMemberId: Id };
  'nudge.read': { nudgeId: Id };

  /** Says what a daily prune deleted. The checkpoint is `null` when no event was. */
  'retention.pruned': { checkpointId: Id | null; eventsDeleted: number; itemsDeleted: number };
}

export interface ToolOutcome {
  callId: Id;
  toolName: string;
  paths: RepoPath[] | null;
  durationMs: number | Unknown;
  /** True when it happened while the server was unreachable and was synced later. */
  offline: boolean;
  /** The client's own clock. The envelope's `ts` is the server's. */
  occurredAt: Timestamp;
}

export interface LeaseEventData {
  leaseId: Id;
  globs: RepoGlob[];
  fence: number;
  expiresAt: Timestamp;
}

export type EventKind = keyof EventData;

/** One recorded event: the envelope, its kind, and that kind's data. */
export type RoomEvent<K extends EventKind = EventKind> = {
  [P in K]: Envelope & { kind: P; data: EventData[P] };
}[K];

/** The only kinds a client may send. The server records the rest itself. */
export const REPORTABLE_KINDS = [
  'prompt.submitted',
  'turn.ended',
  'tool.completed',
  'tool.failed',
  'subagent.ended',
] as const satisfies readonly EventKind[];
export type ReportableKind = (typeof REPORTABLE_KINDS)[number];

/** Written when events are pruned, so the rest of the chain can still be checked. */
export interface Checkpoint {
  id: Id;
  /** The last event deleted, and its hash. The next event's `prev_hash` equals `cutHash`. */
  cutEventId: Id;
  cutHash: string;
  eventsDeleted: number;
  /** The setting in force when the events were pruned. */
  retention: RetentionSettings;
  ts: Timestamp;
  /** Ed25519, by the server's own key, over the other fields. Base64url. */
  signature: string;
}
