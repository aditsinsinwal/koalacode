/**
 * KC-110. KC-111. KC-112. KC-113. KC-114. KC-119. KC-120. KC-125. What can be read and written inside a transaction.
 *
 * Reads and writes: the store's file, through a `Connection`. The rules are in the database, so there
 * are few checks here (`migrations.ts`).
 */
import {
  type Approval,
  type ApprovalRecord,
  type Channel,
  type Checkpoint,
  globKey,
  type Id,
  type KnownSession,
  type KnownSubagent,
  type Lease,
  type LeaseChange,
  type LeaseTable,
  type Member,
  type RoomEvent,
  type RoomSettings,
  type SaltedHash,
  SUBAGENT_HOP_LIMIT,
  sealEvent,
  type Timestamp,
  type UnsealedEvent,
} from '@koalacode/core';

import { type Connection, StoreError } from './connection.ts';
import { MemoryReads, MemoryWrites } from './memory.ts';
import { OldData, readCheckpointKey, readCheckpoints } from './old-data.ts';

/** How long a lease that ended is kept at most: 7 days (D-116, 4). */
export const ENDED_LEASES_KEPT_MS = 7 * 86_400_000;

/** What the store knows about a token. It has only the hash. */
export interface KnownToken {
  memberId: Id;
  /** `null` when it lasts until it is revoked. */
  expiresAt: Timestamp | null;
  revokedAt: Timestamp | null;
}

export interface NewSecret {
  /** SHA-256, as hex. */
  hash: string;
  memberId: Id;
}

export interface StoredApproval extends ApprovalRecord {
  /** The hash of the call that used it. Missing when none did, or when it is not known. */
  usedCallHash?: SaltedHash;
}

/** One tool call of one member. The same id with another hash is another call (D-112, 5). */
export interface CountedCall {
  memberId: Id;
  callId: Id;
  callHash: SaltedHash;
}

export interface ReadTx {
  /** The clock's time, or that of the last event if it is later. The same for the whole transaction. */
  readonly now: Timestamp;
  /** The goal, decisions, tasks, handoffs and nudges, with the private ones. */
  readonly memory: MemoryReads;
  room(): { id: Id; settings: RoomSettings } | null;
  member(id: Id): Member | null;
  /** In the order they were added. */
  members(): Member[];
  sessions(): ReadonlyMap<Id, KnownSession>;
  subagents(): ReadonlyMap<Id, KnownSubagent>;
  session(id: Id): KnownSession | null;
  /** Those of one member that have not ended, by id. */
  openSessions(memberId: Id): KnownSession[];
  /** This sub-agent and those above it, as far up as core looks. Empty when it is unknown. */
  subagentChain(id: Id): KnownSubagent[];
  /** An unknown session counts as private. */
  channelOf(sessionId: Id): Channel;
  event(id: Id): RoomEvent | null;
  /** Oldest first. `null` when there is no event `after`. The limit is at least 1. */
  events(page: { after: Id | null; limit: number }): RoomEvent[] | null;
  /** Newest first. `null` when there is no event `before`. The limit is at least 1. */
  eventsBefore(page: { before: Id | null; limit: number }): RoomEvent[] | null;
  lastHash(): string | null;
  /** As they were. Oldest first, for 7 days, or as long as events are kept if that is less. */
  endedLeases(): Lease[];
  /** For core's arbiter. Includes expired leases. */
  leaseTable(): LeaseTable;
  /** All of them, in the order they were asked for, then by id. */
  approvals(): StoredApproval[];
  /** On any day. */
  isCounted(call: CountedCall): boolean;
  callsToday(memberId: Id): number;
  /** The newest decision about a call with this id by this person, from any session. */
  decidedCall(memberId: Id, callId: Id): RoomEvent<'tool.decided'> | null;
  /** How many approvals were asked for today on behalf of this person. */
  approvalsToday(memberId: Id): number;
  /** The event recorded for a client's own event id, if there is one. */
  reportedAs(sessionId: Id, clientEventId: Id): Id | null;
  /** Also one that has expired or was revoked. */
  token(hash: string): KnownToken | null;
  /** How many of a member's tokens can still be used. */
  usableTokens(memberId: Id): number;
  /** A secret. `null` before the room is made. */
  key(name: 'hash_salt'): string | null;
  /** Oldest first. */
  checkpoints(): Checkpoint[];
  /** The public key for their signatures, base64url. `null` before the first checkpoint. */
  checkpointKey(): string | null;
}

export interface WriteTx extends ReadTx {
  readonly memory: MemoryWrites;
  /** Deletes what is too old. */
  readonly old: OldData;
  /** Works once. */
  createRoom(room: { id: Id; settings: RoomSettings }): void;
  saveSettings(settings: RoomSettings): void;
  addMember(member: Member): void;
  /** Replaces the member with this id. */
  saveMember(member: Member): void;
  /** The channel is `shared` unless it says otherwise. */
  addSession(session: KnownSession, channel?: Channel): void;
  endSession(id: Id): void;
  /** Opens it again. Its channel stays when `channel` is `null`. */
  resumeSession(id: Id, channel: Channel | null): void;
  addSubagent(subagent: KnownSubagent): void;
  /** Sets `ts` to `now`, redacts, seals and stores the event. Returns what was stored. */
  append(event: Omit<UnsealedEvent, 'ts'>): RoomEvent;
  /**
   * Writes an answer of core's arbiter.
   *
   * Expired leases stay until `expiry.ts` ends them.
   */
  applyLeases(change: LeaseChange): void;
  addApproval(approval: Approval): void;
  /**
   * Stores a new state or decision. The rest of an approval never changes, and nothing does once it was
   * used, denied or expired. `usedBy` is the id of the call that used it, with its
   * hash in `usedCallHash`, or of the lease or member that it was for.
   */
  saveApproval(approval: Approval, usedBy: Id | null, usedCallHash?: SaltedHash | null): void;
  /** Counts a call today. Works once for each call. */
  countCall(call: CountedCall): void;
  addReported(report: { sessionId: Id; clientEventId: Id; eventId: Id }): void;
  addToken(token: NewSecret & { expiresAt: Timestamp | null }): void;
  addInvite(invite: NewSecret & { expiresAt: Timestamp }): void;
  /** Uses an invite up and returns its member. `null` when it is unknown, used, expired or revoked. */
  useInvite(hash: string): Id | null;
  /** Cancels a member's tokens and unused invites. Returns how many tokens could still be used. */
  revokeAccess(memberId: Id): number;
  /** Works once for each name. */
  addKey(name: 'hash_salt', value: string): void;
}

interface SessionRow extends Omit<KnownSession, 'ended'> {
  ended: 0 | 1;
}
const SESSIONS = 'select id as sessionId, client, member_id as memberId, ended from sessions';

const sessionFrom = ({ sessionId, client, memberId, ended }: SessionRow): KnownSession => ({
  sessionId,
  client,
  memberId,
  ended: ended === 1,
});

interface SubagentRow {
  id: Id;
  sessionId: Id;
  parentId: Id | null;
}
const subagentFrom = ({ id, sessionId, parentId }: SubagentRow): KnownSubagent => ({
  subagentId: id,
  sessionId,
  parentSubagentId: parentId,
});

interface MemberRow extends Omit<Member, 'caps'> {
  toolCallsPerDay: number | null;
  approvalsPerDay: number | null;
}
const MEMBERS = `
  select id, name, role, state, joined_at as joinedAt,
    tool_calls_per_day as toolCallsPerDay, approvals_per_day as approvalsPerDay
  from members`;

const memberFrom = (row: MemberRow): Member => ({
  id: row.id,
  name: row.name,
  role: row.role,
  state: row.state,
  caps: { toolCallsPerDay: row.toolCallsPerDay, approvalsPerDay: row.approvalsPerDay },
  joinedAt: row.joinedAt,
});

interface LeaseRow extends Omit<Lease, 'globs'> {
  globs: string;
}
const LEASES = `
  select id, state, holder, member_id as memberId, reserved_for as reservedFor, fence,
    task_id as taskId, granted_at as grantedAt, expires_at as expiresAt,
    (select json_group_array(glob order by position) from lease_globs where lease_id = id) as globs
  from leases order by fence`;

const leaseFrom = (row: LeaseRow): Lease => ({
  id: row.id,
  globs: JSON.parse(row.globs) as string[],
  state: row.state,
  holder: row.holder,
  memberId: row.memberId,
  reservedFor: row.reservedFor,
  fence: row.fence,
  taskId: row.taskId,
  grantedAt: row.grantedAt,
  expiresAt: row.expiresAt,
});

interface ApprovalRow extends Omit<Approval, 'subject' | 'soleHumanSelfApproval'> {
  subject: string;
  alone: 0 | 1;
  usedBy: Id | null;
  usedCallHash: SaltedHash | null;
}
const APPROVALS = `
  select id, subject, call_hash as callHash, state, requested_by as requestedBy,
    on_behalf_of as onBehalfOf, requested_at as requestedAt, expires_at as expiresAt,
    decided_by as decidedBy, decided_at as decidedAt, sole_human_self_approval as alone,
    used_by as usedBy, used_call_hash as usedCallHash
  from approvals order by requested_at, id`;

const approvalFrom = ({
  subject,
  alone,
  usedBy,
  usedCallHash,
  ...rest
}: ApprovalRow): StoredApproval => ({
  approval: {
    ...rest,
    subject: JSON.parse(subject) as Approval['subject'],
    soleHumanSelfApproval: alone === 1,
  },
  usedBy,
  ...(usedCallHash === null ? {} : { usedCallHash }),
});

const dayOf = (time: Timestamp): string => time.slice(0, 10);

export class Reads implements ReadTx {
  readonly now: Timestamp;
  readonly memory: MemoryReads;
  protected readonly db: Connection;

  constructor(db: Connection, now: Timestamp) {
    this.db = db;
    this.now = now;
    this.memory = new MemoryReads(db);
  }

  room() {
    const row = this.db.get<{ id: Id; settings: string }>('select id, settings from room');
    if (row === undefined) return null;
    return { id: row.id, settings: JSON.parse(row.settings) as RoomSettings };
  }

  member(id: Id): Member | null {
    const row = this.db.get<MemberRow>(`${MEMBERS} where id = ?`, id);
    return row === undefined ? null : memberFrom(row);
  }

  members(): Member[] {
    return this.db.all<MemberRow>(`${MEMBERS} order by seq`).map(memberFrom);
  }

  sessions(): ReadonlyMap<Id, KnownSession> {
    const sessions = this.db.all<SessionRow>(SESSIONS).map(sessionFrom);
    return new Map(sessions.map((session) => [session.sessionId, session]));
  }

  subagents(): ReadonlyMap<Id, KnownSubagent> {
    const subagents = this.db
      .all<SubagentRow>('select id, session_id as sessionId, parent_id as parentId from subagents')
      .map(subagentFrom);
    return new Map(subagents.map((subagent) => [subagent.subagentId, subagent]));
  }

  session(id: Id): KnownSession | null {
    const row = this.db.get<SessionRow>(`${SESSIONS} where id = ?`, id);
    return row === undefined ? null : sessionFrom(row);
  }

  openSessions(memberId: Id): KnownSession[] {
    return this.db
      .all<SessionRow>(`${SESSIONS} where member_id = ? and ended = 0 order by id`, memberId)
      .map(sessionFrom);
  }

  subagentChain(id: Id): KnownSubagent[] {
    return this.db
      .all<SubagentRow>(
        `with recursive chain (id, sessionId, parentId) as (
           select id, session_id, parent_id from subagents where id = ?
           union
           select above.id, above.session_id, above.parent_id
           from chain join subagents as above on above.id = chain.parentId
           limit ?
         )
         select id, sessionId, parentId from chain`,
        id,
        SUBAGENT_HOP_LIMIT,
      )
      .map(subagentFrom);
  }

  channelOf(sessionId: Id): Channel {
    const row = this.db.get<{ channel: Channel }>(
      'select channel from sessions where id = ?',
      sessionId,
    );
    return row?.channel ?? 'private';
  }

  event(id: Id): RoomEvent | null {
    const row = this.db.get<{ body: string }>('select body from events where event_id = ?', id);
    return row === undefined ? null : (JSON.parse(row.body) as RoomEvent);
  }

  events({ after, limit }: { after: Id | null; limit: number }): RoomEvent[] | null {
    const seq = after === null ? 0 : this.#seqOf(after);
    if (seq === null) return null;
    return this.#eventPage(
      'select body from events where seq > ? order by seq limit ?',
      seq,
      limit,
    );
  }

  eventsBefore({ before, limit }: { before: Id | null; limit: number }): RoomEvent[] | null {
    const seq = before === null ? Number.MAX_SAFE_INTEGER : this.#seqOf(before);
    if (seq === null) return null;
    return this.#eventPage(
      'select body from events where seq < ? order by seq desc limit ?',
      seq,
      limit,
    );
  }

  lastHash(): string | null {
    const row = this.db.get<{ hash: string | null }>('select last_hash as hash from head');
    return row?.hash ?? null;
  }

  endedLeases(): Lease[] {
    return this.db
      .all<{ lease: string }>('select lease from ended_leases order by ended_at, id')
      .map(({ lease }) => JSON.parse(lease) as Lease);
  }

  leaseTable(): LeaseTable {
    return {
      leases: this.db.all<LeaseRow>(LEASES).map(leaseFrom),
      lastFence: this.lastFence(),
      names: new Map(this.members().map(({ id, name }) => [id, name])),
      now: this.now,
    };
  }

  approvals(): StoredApproval[] {
    return this.db.all<ApprovalRow>(APPROVALS).map(approvalFrom);
  }

  isCounted({ memberId, callId, callHash }: CountedCall): boolean {
    const row = this.db.get(
      'select 1 from counted_calls where member_id = ? and call_id = ? and call_hash = ?',
      ...[memberId, callId, callHash],
    );
    return row !== undefined;
  }

  callsToday(memberId: Id): number {
    const row = this.db.get<{ count: number }>(
      'select count(*) as count from counted_calls where member_id = ? and day = ?',
      ...[memberId, dayOf(this.now)],
    );
    return row?.count ?? 0;
  }

  decidedCall(memberId: Id, callId: Id): RoomEvent<'tool.decided'> | null {
    const row = this.db.get<{ body: string }>(
      `select body from newest_calls join events using (seq)
       where newest_calls.member_id = ? and call_id = ?`,
      ...[memberId, callId],
    );
    return row === undefined ? null : (JSON.parse(row.body) as RoomEvent<'tool.decided'>);
  }

  approvalsToday(memberId: Id): number {
    const row = this.db.get<{ count: number }>(
      `select count(*) as count from approvals
       where member_id = ? and substr(requested_at, 1, 10) = ?`,
      ...[memberId, dayOf(this.now)],
    );
    return row?.count ?? 0;
  }

  reportedAs(sessionId: Id, clientEventId: Id): Id | null {
    const row = this.db.get<{ eventId: Id }>(
      `select event_id as eventId from reported
       where session_id = ? and client_event_id = ?`,
      ...[sessionId, clientEventId],
    );
    return row?.eventId ?? null;
  }

  token(hash: string): KnownToken | null {
    const row = this.db.get<KnownToken>(
      `select member_id as memberId, expires_at as expiresAt, revoked_at as revokedAt
       from tokens where hash = ?`,
      hash,
    );
    return row ?? null;
  }

  usableTokens(memberId: Id): number {
    const row = this.db.get<{ count: number }>(
      `select count(*) as count from tokens
       where member_id = ? and revoked_at is null and (expires_at is null or expires_at > ?)`,
      ...[memberId, this.now],
    );
    return row?.count ?? 0;
  }

  key(name: string): string | null {
    const row = this.db.get<{ value: string }>('select value from keys where name = ?', name);
    return row?.value ?? null;
  }

  checkpoints(): Checkpoint[] {
    return readCheckpoints(this.db);
  }

  checkpointKey(): string | null {
    return readCheckpointKey(this.db);
  }

  #seqOf(id: Id): number | null {
    const row = this.db.get<{ seq: number }>('select seq from events where event_id = ?', id);
    return row?.seq ?? null;
  }

  #eventPage(sql: string, seq: number, limit: number): RoomEvent[] {
    // SQLite takes a negative limit as none at all.
    if (!Number.isSafeInteger(limit) || limit < 1) this.db.fail(new StoreError('invariant'));
    return this.db
      .all<{ body: string }>(sql, seq, limit)
      .map(({ body }) => JSON.parse(body) as RoomEvent);
  }

  protected lastFence(): number {
    return this.db.get<{ fence: number }>('select last_fence as fence from head')?.fence ?? 0;
  }
}

export class Writes extends Reads implements WriteTx {
  override readonly memory: MemoryWrites;
  readonly old: OldData;

  constructor(db: Connection, now: Timestamp) {
    super(db, now);
    this.memory = new MemoryWrites(db);
    this.old = new OldData(db, now);
  }

  createRoom({ id, settings }: { id: Id; settings: RoomSettings }): void {
    this.db.runOne(
      'insert into room (only_row, id, settings) values (1, ?, ?)',
      id,
      JSON.stringify(settings),
    );
  }

  saveSettings(settings: RoomSettings): void {
    this.db.runOne('update room set settings = ?', JSON.stringify(settings));
  }

  addMember({ id, name, role, state, caps, joinedAt }: Member): void {
    this.db.runOne(
      `insert into members
         (name, role, state, tool_calls_per_day, approvals_per_day, joined_at, id)
       values (?, ?, ?, ?, ?, ?, ?)`,
      ...[name, role, state, caps.toolCallsPerDay, caps.approvalsPerDay, joinedAt, id],
    );
  }

  saveMember({ id, name, role, state, caps, joinedAt }: Member): void {
    this.db.runOne(
      `update members set name = ?, role = ?, state = ?,
         tool_calls_per_day = ?, approvals_per_day = ?, joined_at = ?
       where id = ?`,
      ...[name, role, state, caps.toolCallsPerDay, caps.approvalsPerDay, joinedAt, id],
    );
  }

  addSession(
    { sessionId, client, memberId, ended }: KnownSession,
    channel: Channel = 'shared',
  ): void {
    this.db.runOne(
      'insert into sessions (id, client, member_id, ended, channel) values (?, ?, ?, ?, ?)',
      ...[sessionId, client, memberId, ended ? 1 : 0, channel],
    );
  }

  endSession(id: Id): void {
    this.db.runOne('update sessions set ended = 1 where id = ?', id);
  }

  resumeSession(id: Id, channel: Channel | null): void {
    this.db.runOne(
      'update sessions set ended = 0, channel = ifnull(?, channel) where id = ?',
      channel,
      id,
    );
  }

  addSubagent({ subagentId, sessionId, parentSubagentId }: KnownSubagent): void {
    this.db.runOne(
      'insert into subagents (id, session_id, parent_id) values (?, ?, ?)',
      ...[subagentId, sessionId, parentSubagentId],
    );
  }

  append(event: Omit<UnsealedEvent, 'ts'>): RoomEvent {
    const sealed = sealEvent({ ...event, ts: this.now } as UnsealedEvent, this.lastHash());
    if (!sealed.ok) return this.db.fail(new StoreError('invariant'));
    this.db.runOne('insert into events (body) values (?)', JSON.stringify(sealed.value));
    return sealed.value;
  }

  applyLeases(change: LeaseChange): void {
    this.db.whole(() => this.#applyLeases(change));
  }

  #applyLeases({ changed, ended, lastFence }: LeaseChange): void {
    const ids = [...ended, ...changed.map(({ id }) => id)];
    // The globs of a lease that is listed twice would be mixed up.
    if (new Set(ids).size !== ids.length) this.db.fail(new StoreError('invariant'));
    if (ended.length > 0) this.#keepEnded(new Set(ended));
    // A glob may move between these leases, so none of them keeps its globs while they are written.
    for (const id of ids) this.db.run('delete from lease_globs where lease_id = ?', id);
    for (const id of ended) this.db.runOne('delete from leases where id = ?', id);
    for (const lease of changed.toSorted((a, b) => a.fence - b.fence)) this.#saveLease(lease);
    if (this.lastFence() !== lastFence) this.db.fail(new StoreError('invariant'));
  }

  addApproval(approval: Approval): void {
    const { id, subject, callHash, state, requestedBy, onBehalfOf } = approval;
    const { requestedAt, expiresAt, decidedBy, decidedAt, soleHumanSelfApproval } = approval;
    this.db.runOne(
      `insert into approvals
         (id, subject, call_hash, state, requested_by, on_behalf_of, requested_at, expires_at,
          decided_by, decided_at, sole_human_self_approval)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...[id, JSON.stringify(subject), callHash, state, requestedBy, onBehalfOf, requestedAt],
      ...[expiresAt, decidedBy, decidedAt, soleHumanSelfApproval ? 1 : 0],
    );
  }

  saveApproval(
    { id, state, decidedBy, decidedAt, soleHumanSelfApproval }: Approval,
    usedBy: Id | null,
    usedCallHash: SaltedHash | null = null,
  ): void {
    this.db.runOne(
      `update approvals set state = ?, decided_by = ?, decided_at = ?,
         sole_human_self_approval = ?, used_by = ?, used_call_hash = ?
       where id = ?`,
      ...[state, decidedBy, decidedAt, soleHumanSelfApproval ? 1 : 0, usedBy, usedCallHash, id],
    );
  }

  countCall({ memberId, callId, callHash }: CountedCall): void {
    this.db.runOne(
      'insert into counted_calls (member_id, call_id, call_hash, day) values (?, ?, ?, ?)',
      ...[memberId, callId, callHash, dayOf(this.now)],
    );
  }

  addReported({ sessionId, clientEventId, eventId }: Parameters<WriteTx['addReported']>[0]): void {
    this.db.runOne(
      'insert into reported (session_id, client_event_id, event_id) values (?, ?, ?)',
      ...[sessionId, clientEventId, eventId],
    );
  }

  addToken({ hash, memberId, expiresAt }: NewSecret & { expiresAt: Timestamp | null }): void {
    this.db.runOne(
      'insert into tokens (hash, member_id, created_at, expires_at) values (?, ?, ?, ?)',
      ...[hash, memberId, this.now, expiresAt],
    );
  }

  addInvite({ hash, memberId, expiresAt }: NewSecret & { expiresAt: Timestamp }): void {
    this.db.runOne(
      'insert into invites (hash, member_id, created_at, expires_at) values (?, ?, ?, ?)',
      ...[hash, memberId, this.now, expiresAt],
    );
  }

  useInvite(hash: string): Id | null {
    const row = this.db.get<{ memberId: Id }>(
      `update invites set used_at = ?
       where hash = ? and used_at is null and revoked_at is null and expires_at > ?
       returning member_id as memberId`,
      ...[this.now, hash, this.now],
    );
    return row?.memberId ?? null;
  }

  revokeAccess(memberId: Id): number {
    const usable = this.usableTokens(memberId);
    this.db.run(
      'update tokens set revoked_at = ? where member_id = ? and revoked_at is null',
      ...[this.now, memberId],
    );
    this.db.run(
      `update invites set revoked_at = ?
       where member_id = ? and used_at is null and revoked_at is null`,
      ...[this.now, memberId],
    );
    return usable;
  }

  addKey(name: string, value: string): void {
    this.db.runOne('insert into keys (name, value) values (?, ?)', name, value);
  }

  /** Before the leases change. Deletes those that were kept long enough. */
  #keepEnded(ids: ReadonlySet<Id>): void {
    const oldest = new Date(Date.parse(this.now) - ENDED_LEASES_KEPT_MS).toISOString();
    this.old.deleteEndedLeases(oldest);
    for (const lease of this.leaseTable().leases.filter(({ id }) => ids.has(id))) {
      this.db.runOne(
        'insert into ended_leases (lease, ended_at) values (?, ?)',
        ...[JSON.stringify(lease), this.now],
      );
    }
  }

  #saveLease(lease: Lease): void {
    this.db.runOne(
      `insert into leases
         (id, state, holder, member_id, reserved_for, fence, task_id, granted_at, expires_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (id) do update set state = excluded.state, holder = excluded.holder,
         member_id = excluded.member_id, reserved_for = excluded.reserved_for,
         fence = excluded.fence, task_id = excluded.task_id,
         granted_at = excluded.granted_at, expires_at = excluded.expires_at`,
      ...[lease.id, lease.state, lease.holder, lease.memberId, lease.reservedFor, lease.fence],
      ...[lease.taskId, lease.grantedAt, lease.expiresAt],
    );
    for (const [position, glob] of lease.globs.entries()) {
      this.db.runOne(
        'insert into lease_globs (lease_id, state, position, glob, glob_key) values (?, ?, ?, ?, ?)',
        ...[lease.id, lease.state, position, glob, globKey(glob)],
      );
    }
  }
}
