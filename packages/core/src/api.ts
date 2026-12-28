/**
 * KC-003. Every endpoint of server API v1: who may call it, what it takes, what it returns.
 *
 * Purity: types and constants only.
 * Reads: nothing.
 *
 * `docs/api-v1.md` explains the behaviour. This file is the exact shape.
 */
import type { ActionClass, Approval, ApprovalState, DestructiveOperation } from './approvals.ts';
import type { Brief } from './brief.ts';
import type { ErrorCode, Failure } from './errors.ts';
import type {
  Channel,
  Checkpoint,
  EventData,
  ReportableKind,
  RoomEvent,
  ToolAction,
} from './events.ts';
import type { Id, RepoGlob, RepoPath, SaltedHash, Timestamp, Unknown } from './ids.ts';
import type { Lease, LeaseProof } from './leases.ts';
import type {
  Decision,
  Goal,
  Handoff,
  HandoffRecipient,
  HandoffState,
  Nudge,
  Task,
  TaskState,
} from './memory.ts';
import type { Message } from './messages.ts';
import type { AgentClient, AgentPrincipal, Role, SubagentPrincipal } from './principals.ts';
import type {
  FailMode,
  Member,
  MemberSummary,
  RetentionSettings,
  RoomSettings,
  UsageCaps,
} from './settings.ts';

/** `major.minor`. Adding to the contract raises the minor. The major is the `/v1` in every path. */
export const API_VERSION = '1.7';

/** Request headers, besides `Authorization` and `Content-Type`. */
export const HEADERS = {
  /** The oldest contract version that has everything this request uses. */
  version: 'Koala-Version',
  /** The caller's `EventClient`. */
  client: 'Koala-Client',
  /** Present when an agent is acting. Absent when a person is. */
  session: 'Koala-Session',
  subagent: 'Koala-Subagent',
  correlation: 'Koala-Correlation',
  causation: 'Koala-Causation',
  model: 'Koala-Model',
} as const;

/** Longer or larger input is refused with `invalidInput`. Text is counted in characters. */
export const LIMITS = {
  bodyBytes: 262_144,
  title: 120,
  goalText: 2_000,
  itemText: 4_000,
  nudgeText: 500,
  path: 1_024,
  /** In one path or glob, the file name included. */
  pathParts: 64,
  paths: 200,
  leaseGlobs: 50,
  /** All globs of one claim together (D-120). */
  claimGlobs: 2_048,
  /** All globs of the leases a member holds (D-120). */
  memberGlobs: 8_192,
  /** Leases a member holds (D-131). As many as one decision can have proofs for. */
  memberLeases: 200,
  eventsPerBatch: 100,
  pageSize: 100,
  leaseMinutes: { default: 60, max: 480 },
  pendingLeaseMinutes: 30,
  approvalHours: 24,
  inviteHours: 72,
  retentionDays: { min: 1, max: 3_650 },
  roomName: 64,
  memberName: 32,
  toolName: 128,
  model: 128,
  branch: 255,
  commit: { min: 7, max: 64 },
  worktree: 255,
  /** Invite and setup codes, page cursors and brief cursors. */
  opaque: 256,
  protectedPaths: 200,
  /** Lease proofs in one decision, and leases passed on in one handoff. */
  leaseRefs: 200,
  nudgeIds: 100,
  briefTokens: { min: 200, max: 20_000 },
  capPerDay: 1_000_000,
  /** Steps from a sub-agent up to its session. One started by the session itself is 1 step away. */
  subagentHops: 8,
} as const;

/** The body of every error, and of a denied decision. */
export type ErrorBody<C extends ErrorCode = ErrorCode> = Failure<C> & Message;
export interface ErrorResponse {
  error: ErrorBody;
}

export interface Page<T> {
  items: T[];
  /** Pass it as `cursor` to get the next page. `null` on the last page. */
  nextCursor: string | null;
}

export interface PageQuery {
  cursor?: string;
  /** 1 to `LIMITS.pageSize`, which is also the default. */
  limit?: number;
}

export interface RoomIdentity {
  id: Id;
  name: string;
}

export interface IssuedToken {
  /** Shown once. The server keeps only its hash. */
  token: string;
  /** `null` when it lasts until it is revoked. */
  expiresAt: Timestamp | null;
}

export interface Invite {
  /** Single use. The link is `<server-url>/join#<code>`. */
  code: string;
  expiresAt: Timestamp;
}

export interface DashboardLink {
  /** Single use. The link is `<server-url>/dashboard/sign-in?code=<code>`. */
  code: string;
  expiresAt: Timestamp;
}

export interface DecideRequest {
  /** The client's id for this tool call. Asking again with the same id is counted once. */
  callId: Id;
  /** Over the tool's name and full input. Ties a destructive approval to this exact call. */
  callHash: SaltedHash;
  toolName: string;
  action: ToolAction;
  /** `null` when the client cannot tell. */
  paths: RepoPath[] | null;
  /** True when it also touches something outside the repository. */
  outsideRepo: boolean;
  destructive: DestructiveOperation | null;
  /** The leases the caller believes it holds. A lease that is not shown does not count. */
  leases: LeaseProof[];
}

export type DecideResponse =
  | {
      decision: 'allow';
      /** The leases this call relied on, so the client can renew them in time. */
      leases: Pick<Lease, 'id' | 'expiresAt'>[];
      /** The approval this call used up. */
      approvalId: Id | null;
    }
  | { decision: 'deny'; error: ErrorBody };

/** One client event. Its attribution is its own, because an offline batch can span prompts. */
export type ReportedEvent = {
  [K in ReportableKind]: {
    /** Sending the same id again changes nothing. */
    clientEventId: Id;
    kind: K;
    data: EventData[K];
    subagentId: Id | null;
    correlationId: Id | Unknown;
    causationId: Id | null;
    model: string | Unknown;
  };
}[ReportableKind];

export interface StatusResponse {
  room: RoomIdentity;
  me: MemberSummary;
  members: MemberSummary[];
  /** Everyone's leases, live and pending. */
  leases: Lease[];
  /** Pending approvals this member asked for or may decide. */
  approvals: Approval[];
  unreadNudges: number;
  openHandoffs: number;
  usage: { caps: UsageCaps; toolCallsToday: number; approvalsToday: number; resetsAt: Timestamp };
  failMode: FailMode;
  retention: RetentionSettings;
}

export interface ExportResponse {
  format: 'koalacode-export-1';
  exportedAt: Timestamp;
  room: RoomIdentity;
  settings: RoomSettings;
  members: Member[];
  /** Oldest first, with nothing filtered out. */
  events: RoomEvent[];
  checkpoints: Checkpoint[];
  /** Ed25519, base64url. Checks the checkpoints' signatures. `null` before the first checkpoint. */
  checkpointPublicKey: string | null;
  /** The current goal is last. */
  goals: Goal[];
  decisions: Decision[];
  tasks: Task[];
  handoffs: Handoff[];
  nudges: Nudge[];
  approvals: Approval[];
  leases: Lease[];
}

type NoBody = null;
type Empty = Record<string, never>;

interface Shape {
  query: object | null;
  request: object | null;
  response: object;
}

/** Fields that may be left out are optional in requests. Responses always carry every field. */
export interface Api {
  'GET /v1/health': {
    query: null;
    request: NoBody;
    response: { status: 'ok'; apiVersion: string; serverVersion: string; roomReady: boolean };
  };
  'POST /v1/room': {
    query: null;
    request: { setupCode: string; ownerName: string; settings: RoomSettings };
    response: IssuedToken & { room: RoomIdentity; member: MemberSummary };
  };
  'POST /v1/join': {
    query: null;
    request: { inviteCode: string };
    response: IssuedToken & { room: RoomIdentity; member: MemberSummary };
  };
  'POST /v1/dashboard/links': { query: null; request: Empty; response: DashboardLink };
  'GET /v1/status': { query: null; request: NoBody; response: StatusResponse };

  'POST /v1/sessions': {
    query: null;
    request: {
      /** The client's own session id. Sending a known one resumes it. */
      sessionId: Id;
      client: AgentClient;
      model: string | Unknown;
      /** The default is `shared`. */
      channel?: Channel;
      /** The worktree's folder name, never its full path. */
      worktree: string | null;
      branch: string | null;
    };
    response: {
      principal: AgentPrincipal;
      resumed: boolean;
      me: MemberSummary;
      failMode: FailMode;
      /** The key for every `SaltedHash` that this member's clients send. Never log it. */
      hashSalt: string;
      /** Open handoffs this session may accept. */
      handoffs: Handoff[];
    };
  };
  'POST /v1/sessions/{id}/subagents': {
    query: null;
    request: { subagentId: Id; parentSubagentId: Id | null };
    response: { principal: SubagentPrincipal };
  };
  'POST /v1/sessions/{id}/end': {
    query: null;
    /** `pending` keeps the leases for the same member for a while. */
    request: { leases: 'release' | 'pending' };
    response: { leases: Lease[] };
  };

  'POST /v1/decide': { query: null; request: DecideRequest; response: DecideResponse };
  'POST /v1/events': {
    query: null;
    request: { events: ReportedEvent[] };
    response: { recorded: { clientEventId: Id; eventId: Id }[] };
  };
  'GET /v1/events': {
    /**
     * `after` is the last `event_id` you have, in the order you ask for. The default order is `oldest`, which
     * has the oldest events first.
     */
    query: { after?: Id; limit?: number; order?: 'oldest' | 'newest' };
    request: NoBody;
    response: { items: RoomEvent[]; more: boolean };
  };

  'GET /v1/leases': { query: null; request: NoBody; response: { items: Lease[] } };
  'POST /v1/leases': {
    query: null;
    request: { globs: RepoGlob[]; minutes?: number; taskId?: Id };
    response: Lease;
  };
  'DELETE /v1/leases/{id}': { query: null; request: NoBody; response: Empty };
  'POST /v1/leases/{id}/break': {
    query: null;
    request: { approvalId?: Id };
    response: Empty;
  };

  'GET /v1/approvals': {
    query: PageQuery & { state?: ApprovalState; actionClass?: ActionClass };
    request: NoBody;
    response: Page<Approval>;
  };
  'GET /v1/approvals/{id}': { query: null; request: NoBody; response: Approval };
  'POST /v1/approvals': {
    query: null;
    /** For a tool call, the server takes the subject from the decision it already recorded. */
    request:
      | { callId: Id }
      | { subject: Extract<Approval['subject'], { actionClass: 'lease-break' | 'role-change' }> };
    response: Approval;
  };
  'POST /v1/approvals/{id}/decision': {
    query: null;
    request: { decision: 'approved' | 'denied' };
    response: Approval;
  };

  'GET /v1/brief': {
    /** With `since`, only what changed. `budget` can lower the room's budget, not raise it. */
    query: { budget?: number; since?: string };
    request: NoBody;
    response: Brief;
  };
  'GET /v1/goal': { query: null; request: NoBody; response: { goal: Goal | null } };
  'PUT /v1/goal': { query: null; request: { text: string }; response: { goal: Goal } };

  'GET /v1/decisions': { query: PageQuery; request: NoBody; response: Page<Decision> };
  'POST /v1/decisions': {
    query: null;
    request: { title: string; text: string; supersedes?: Id };
    response: Decision;
  };

  'GET /v1/tasks': {
    query: PageQuery & { state?: TaskState; assigneeId?: Id; branch?: string };
    request: NoBody;
    response: Page<Task>;
  };
  'GET /v1/tasks/{id}': { query: null; request: NoBody; response: Task };
  'POST /v1/tasks': {
    query: null;
    request: { title: string; text?: string; globs?: RepoGlob[]; assigneeId?: Id };
    response: Task;
  };
  'PATCH /v1/tasks/{id}': {
    query: null;
    request: {
      title?: string;
      text?: string;
      state?: TaskState;
      globs?: RepoGlob[];
      branch?: string | null;
      assigneeId?: Id | null;
      /** Who the caller thinks has the task. Required with `assigneeId`, so a race has one winner. */
      expectedAssigneeId?: Id | null;
    };
    response: Task;
  };

  'GET /v1/handoffs': {
    query: PageQuery & { state?: HandoffState; to?: 'me' };
    request: NoBody;
    response: Page<Handoff>;
  };
  'POST /v1/handoffs': {
    query: null;
    request: {
      to: HandoffRecipient;
      /** The default is `shared`. */
      channel?: Channel;
      draftedBy: 'member' | 'agent';
      /** The member has read this exact text and agreed to store it. Anything else is refused. */
      confirmedByMember: true;
      done: string;
      remaining: string;
      openQuestions: string;
      taskId?: Id;
      branch?: string;
      commit?: string;
      worktree?: string;
      /** The caller's own leases to keep for the recipient. */
      leaseIds?: Id[];
    };
    response: Handoff;
  };
  'POST /v1/handoffs/{id}/accept': {
    query: null;
    request: Empty;
    /** The leases that moved to the caller, with their new fences. */
    response: { handoff: Handoff; leases: Lease[] };
  };

  'GET /v1/nudges': {
    query: PageQuery & { unread?: boolean };
    request: NoBody;
    response: Page<Nudge>;
  };
  'POST /v1/nudges': {
    query: null;
    /** The default channel is `private`. */
    request: { toMemberId: Id; text: string; channel?: Channel };
    response: Nudge;
  };
  'POST /v1/nudges/read': { query: null; request: { nudgeIds: Id[] }; response: Empty };

  'GET /v1/members': { query: null; request: NoBody; response: { items: Member[] } };
  'POST /v1/members': {
    query: null;
    request: { name: string; role: Role; caps?: UsageCaps };
    response: { member: Member; invite: Invite };
  };
  'PATCH /v1/members/{id}': {
    query: null;
    /** `approvalId` is for a role change, when the policy asks for one. */
    request: { name?: string; role?: Role; caps?: UsageCaps; approvalId?: Id };
    response: Member;
  };
  'POST /v1/members/{id}/invites': { query: null; request: Empty; response: Invite };
  'POST /v1/members/{id}/revoke': {
    query: null;
    request: Empty;
    response: { tokensRevoked: number };
  };
  'POST /v1/members/{id}/forget': { query: null; request: Empty; response: Member };

  'GET /v1/settings': { query: null; request: NoBody; response: RoomSettings };
  'PATCH /v1/settings': {
    query: null;
    /** A setting that is sent replaces the whole of its old value. */
    request: Partial<RoomSettings>;
    response: RoomSettings;
  };
  'GET /v1/export': { query: null; request: NoBody; response: ExportResponse };
}

export type Endpoint = keyof Api;
export type RequestOf<E extends Endpoint> = Api[E]['request'];
export type ResponseOf<E extends Endpoint> = Api[E]['response'];
export type QueryOf<E extends Endpoint> = Api[E]['query'];

/** Fails to compile if an endpoint lacks a query, request or response. */
type Complete<T extends Record<keyof T, Shape>> = T;
export type CheckedApi = Complete<Api>;

export interface EndpointRule {
  /** Roles that may call it. `null` means it is called without a member token. */
  roles: readonly Role[] | null;
  /** False when only a person may call it, never an agent session. */
  agents: boolean;
}

const EVERYONE = ['owner', 'operator', 'contributor', 'viewer'] as const;
const EDITORS = ['owner', 'operator', 'contributor'] as const;
const BREAKERS = ['owner', 'operator'] as const;
const OWNER = ['owner'] as const;

const open: EndpointRule = { roles: null, agents: false };
const everyone: EndpointRule = { roles: EVERYONE, agents: true };
const people: EndpointRule = { roles: EVERYONE, agents: false };
const editors: EndpointRule = { roles: EDITORS, agents: true };
const owner: EndpointRule = { roles: OWNER, agents: false };

/** Who may call what. The server checks this first, then anything the endpoint adds. */
export const ENDPOINTS: Readonly<Record<Endpoint, EndpointRule>> = {
  'GET /v1/health': open,
  'POST /v1/room': open,
  'POST /v1/join': open,
  'POST /v1/dashboard/links': people,
  'GET /v1/status': everyone,
  'POST /v1/sessions': everyone,
  'POST /v1/sessions/{id}/subagents': everyone,
  'POST /v1/sessions/{id}/end': everyone,
  'POST /v1/decide': everyone,
  'POST /v1/events': everyone,
  'GET /v1/events': everyone,
  'GET /v1/leases': everyone,
  'POST /v1/leases': editors,
  'DELETE /v1/leases/{id}': editors,
  'POST /v1/leases/{id}/break': { roles: BREAKERS, agents: false },
  'GET /v1/approvals': everyone,
  'GET /v1/approvals/{id}': everyone,
  'POST /v1/approvals': editors,
  /** The approval policy then says which of these roles may decide. */
  'POST /v1/approvals/{id}/decision': { roles: EDITORS, agents: false },
  'GET /v1/brief': everyone,
  'GET /v1/goal': everyone,
  'PUT /v1/goal': editors,
  'GET /v1/decisions': everyone,
  'POST /v1/decisions': editors,
  'GET /v1/tasks': everyone,
  'GET /v1/tasks/{id}': everyone,
  'POST /v1/tasks': editors,
  'PATCH /v1/tasks/{id}': editors,
  'GET /v1/handoffs': everyone,
  'POST /v1/handoffs': editors,
  'POST /v1/handoffs/{id}/accept': editors,
  'GET /v1/nudges': everyone,
  'POST /v1/nudges': editors,
  'POST /v1/nudges/read': everyone,
  'GET /v1/members': owner,
  'POST /v1/members': owner,
  'PATCH /v1/members/{id}': owner,
  'POST /v1/members/{id}/invites': owner,
  'POST /v1/members/{id}/revoke': owner,
  'POST /v1/members/{id}/forget': owner,
  'GET /v1/settings': owner,
  'PATCH /v1/settings': owner,
  'GET /v1/export': owner,
};
