/**
 * KC-110. KC-111. What can be read and written inside a transaction.
 *
 * Reads and writes: the store's file, through a `Connection`. The rules are in the database, so there
 * are few checks here (`migrations.ts`).
 */
import {
  type AgentClient,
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
  sealEvent,
  type Timestamp,
  type UnsealedEvent,
} from '@koalacode/core';

import { type Connection, StoreError } from './connection.ts';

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

export interface ReadTx {
  /** The clock's time, or that of the last event if it is later. The same for the whole transaction. */
  readonly now: Timestamp;
  room(): { id: Id; settings: RoomSettings } | null;
  member(id: Id): Member | null;
  /** In the order they were added. */
  members(): Member[];
  sessions(): ReadonlyMap<Id, KnownSession>;
  subagents(): ReadonlyMap<Id, KnownSubagent>;
  /** Oldest first. `null` when there is no event `after`. The limit is at least 1. */
  events(page: { after: Id | null; limit: number }): RoomEvent[] | null;
  lastHash(): string | null;
  /** For core's arbiter. Includes expired leases. */
  leaseTable(): LeaseTable;
  /** Also one that has expired or was revoked. */
  token(hash: string): KnownToken | null;
  /** How many of a member's tokens can still be used. */
  usableTokens(memberId: Id): number;
}

export interface WriteTx extends ReadTx {
  /** Works once. */
  createRoom(room: { id: Id; settings: RoomSettings }): void;
  saveSettings(settings: RoomSettings): void;
  addMember(member: Member): void;
  /** Replaces the member with this id. */
  saveMember(member: Member): void;
  addSession(session: KnownSession): void;
  endSession(id: Id): void;
  addSubagent(subagent: KnownSubagent): void;
  /** Sets `ts` to `now`, redacts, seals and stores the event. Returns what was stored. */
  append(event: Omit<UnsealedEvent, 'ts'>): RoomEvent;
  /**
   * Writes an answer of core's arbiter.
   *
   * Expired leases stay until the caller ends them: with this method and a `lease.expired` event for
   * each, in the same transaction, before it changes anything else (KC-112).
   */
  applyLeases(change: LeaseChange): void;
  addToken(token: NewSecret & { expiresAt: Timestamp | null }): void;
  addInvite(invite: NewSecret & { expiresAt: Timestamp }): void;
  /** Uses an invite up and returns its member. `null` when it is unknown, used, expired or revoked. */
  useInvite(hash: string): Id | null;
  /** Cancels a member's tokens and unused invites. Returns how many tokens could still be used. */
  revokeAccess(memberId: Id): number;
  /** Works once for each name. */
  addKey(name: 'hash_salt', value: string): void;
}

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

export class Reads implements ReadTx {
  readonly now: Timestamp;
  protected readonly db: Connection;

  constructor(db: Connection, now: Timestamp) {
    this.db = db;
    this.now = now;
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
    const rows = this.db.all<{ id: Id; client: AgentClient; memberId: Id; ended: 0 | 1 }>(
      'select id, client, member_id as memberId, ended from sessions',
    );
    return new Map(
      rows.map(({ id, client, memberId, ended }) => [
        id,
        { sessionId: id, client, memberId, ended: ended === 1 },
      ]),
    );
  }

  subagents(): ReadonlyMap<Id, KnownSubagent> {
    const rows = this.db.all<{ id: Id; sessionId: Id; parentId: Id | null }>(
      'select id, session_id as sessionId, parent_id as parentId from subagents',
    );
    return new Map(
      rows.map(({ id, sessionId, parentId }) => [
        id,
        { subagentId: id, sessionId, parentSubagentId: parentId },
      ]),
    );
  }

  events({ after, limit }: { after: Id | null; limit: number }): RoomEvent[] | null {
    // SQLite takes a negative limit as none at all.
    if (!Number.isSafeInteger(limit) || limit < 1) this.db.fail(new StoreError('invariant'));
    let seq = 0;
    if (after !== null) {
      const row = this.db.get<{ seq: number }>('select seq from events where event_id = ?', after);
      if (row === undefined) return null;
      seq = row.seq;
    }
    return this.db
      .all<{ body: string }>(
        'select body from events where seq > ? order by seq limit ?',
        seq,
        limit,
      )
      .map(({ body }) => JSON.parse(body) as RoomEvent);
  }

  lastHash(): string | null {
    const row = this.db.get<{ hash: string | null }>('select last_hash as hash from head');
    return row?.hash ?? null;
  }

  leaseTable(): LeaseTable {
    return {
      leases: this.db.all<LeaseRow>(LEASES).map(leaseFrom),
      lastFence: this.lastFence(),
      names: new Map(this.members().map(({ id, name }) => [id, name])),
      now: this.now,
    };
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

  protected lastFence(): number {
    return this.db.get<{ fence: number }>('select last_fence as fence from head')?.fence ?? 0;
  }
}

export class Writes extends Reads implements WriteTx {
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

  addSession({ sessionId, client, memberId, ended }: KnownSession): void {
    this.db.runOne(
      'insert into sessions (id, client, member_id, ended) values (?, ?, ?, ?)',
      ...[sessionId, client, memberId, ended ? 1 : 0],
    );
  }

  endSession(id: Id): void {
    this.db.runOne('update sessions set ended = 1 where id = ?', id);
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
    // A glob may move between these leases, so none of them keeps its globs while they are written.
    for (const id of ids) this.db.run('delete from lease_globs where lease_id = ?', id);
    for (const id of ended) this.db.runOne('delete from leases where id = ?', id);
    for (const lease of changed.toSorted((a, b) => a.fence - b.fence)) this.#saveLease(lease);
    if (this.lastFence() !== lastFence) this.db.fail(new StoreError('invariant'));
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
