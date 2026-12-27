/** KC-112. KC-113. Shared by the tests of decide, leases, approvals and the log: a room with a team, and what they ask for. */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import {
  type ActionClass,
  type Approval,
  type ApprovalRecord,
  type ApprovalRule,
  type ApprovalSubject,
  type Channel,
  type DecideRequest,
  describeFailure,
  type Failure,
  type Id,
  type Lease,
  type ReportedEvent,
  type RequestOf,
  type RoomEvent,
  type UsageCaps,
} from '@koalacode/core';

import { at, lease } from './helpers.ts';
import { call, events, HOUR, joined, newRoom, ok, type Person, type Room } from './http-helpers.ts';

/** The first midnight in UTC after the tests' first moment. */
export const MIDNIGHT = 15 * HOUR;
export const EDITORS = ['owner', 'operator', 'contributor'] as const;

export const hash = (digit: string) => `hmac-sha256:${digit.repeat(64)}`;

export interface Team extends Room {
  ana: Person;
  ben: Person;
  kim: Person;
}

/**
 * The owner sam, the contributors ana and ben, and the viewer kim. Sessions: `s_sam`, `s_ana`, `s_ana2`,
 * `s_ben` and `s_kim`, all of codex, and ana's private `s_quiet` and ended `s_over`. `s_ana` has the
 * sub-agent `a_1`, which has `a_2`. `s_ana2` has `b_1`.
 */
export async function newTeam(t: TestContext): Promise<Team> {
  const room = await newRoom(t);
  const ana = await joined(room, 'ana');
  const ben = await joined(room, 'ben');
  const kim = await joined(room, 'kim', 'viewer');
  const sessions: [Id, Person, Channel?][] = [
    ['s_sam', room.owner],
    ['s_ana', ana],
    ['s_ana2', ana],
    ['s_ben', ben],
    ['s_kim', kim],
    ['s_quiet', ana, 'private'],
    ['s_over', ana],
  ];
  room.store().write((tx) => {
    for (const [sessionId, { id: memberId }, channel] of sessions) {
      const session = { sessionId, client: 'codex', memberId, ended: false } as const;
      if (channel === undefined) tx.addSession(session);
      else tx.addSession(session, channel);
    }
    tx.endSession('s_over');
    tx.addSubagent({ subagentId: 'a_1', sessionId: 's_ana', parentSubagentId: null });
    tx.addSubagent({ subagentId: 'a_2', sessionId: 's_ana', parentSubagentId: 'a_1' });
    tx.addSubagent({ subagentId: 'b_1', sessionId: 's_ana2', parentSubagentId: null });
  });
  return Object.assign(room, { ana, ben, kim });
}

export const moveTo = (room: Room, seconds: number): void => {
  room.clock.now = new Date(at(seconds));
};

export function setCaps(room: Room, { id }: Person, toolCallsPerDay: number | null): void {
  room.store().write((tx) => {
    const caps: UsageCaps = { toolCallsPerDay, approvalsPerDay: 0 };
    tx.saveMember({ ...(tx.member(id) ?? assert.fail(id)), caps });
  });
}

/** A live lease of a session of codex. */
export function addLease(
  room: Room,
  { id: memberId }: Person,
  session: Id,
  [id, fence, ...globs]: [Id, number, ...string[]],
  over: Partial<Lease> = {},
): void {
  const holder = `agent:codex:${session}` as const;
  const added = lease(id, fence, globs, { holder, memberId, ...over });
  room.store().write((tx) => tx.applyLeases({ changed: [added], ended: [], lastFence: fence }));
}

export const deletion = (paths: string[] | null = null): ApprovalSubject => ({
  actionClass: 'destructive',
  operation: 'recursive-delete',
  paths,
});
export const edit = (...paths: string[]): ApprovalSubject => ({
  actionClass: 'protected-path',
  paths,
});

/** An approved approval for a member. A deletion is for the call with the hash `d`. */
export const approval = (
  id: Id,
  { id: memberId }: Pick<Person, 'id'>,
  subject: ApprovalSubject,
  over: Partial<Approval> = {},
): Approval => ({
  id,
  subject,
  callHash: subject.actionClass === 'destructive' ? hash('d') : null,
  state: 'approved',
  requestedBy: `human:${memberId}`,
  onBehalfOf: `human:${memberId}`,
  requestedAt: at(0),
  expiresAt: at(24 * HOUR),
  decidedBy: null,
  decidedAt: null,
  soleHumanSelfApproval: false,
  ...over,
});

export const addApprovals = (room: Room, ...approvals: Approval[]): void =>
  room.store().write((tx) => {
    for (const each of approvals) tx.addApproval(each);
  });

/** What became of an approval: its state, and the call that used it. */
export function fate(room: Room, id: Id): [Approval['state'], Id | null] {
  const records: ApprovalRecord[] = room.store().read((tx) => tx.approvals());
  const found = records.find((record) => record.approval.id === id) ?? assert.fail(id);
  return [found.approval.state, found.usedBy];
}

// Requests.

/** Sends these headers, and by default comes from codex like the sessions. */
export const as = (session?: Id, subagent?: Id) => ({
  'Koala-Client': 'codex',
  'Koala-Session': session,
  'Koala-Subagent': subagent,
});

/** By default a read, which nothing but the cap can stop. */
export const decide = (
  room: Room,
  { token }: Person,
  over: Partial<DecideRequest> = {},
  headers: Record<string, string | undefined> = as(),
) =>
  call(room, 'POST /v1/decide', {
    token,
    headers,
    body: {
      callId: 'call_1',
      callHash: hash('a'),
      toolName: 'Tool',
      action: 'read',
      paths: ['src/a.ts'],
      outsideRepo: false,
      destructive: null,
      leases: [],
      ...over,
    },
  });
type Decided = Awaited<ReturnType<typeof decide>>;

/** Deletes something, which the suggested policy asks everyone an approval for. */
export const DELETE = {
  action: 'execute',
  callHash: hash('d'),
  paths: null,
  destructive: 'recursive-delete',
} as const satisfies Partial<DecideRequest>;

export function allowed(
  answer: Decided,
  approvalId: Id | null = null,
  leases: { id: Id; expiresAt: string }[] = [],
  hint = '',
): void {
  assert.deepEqual(ok(answer), { decision: 'allow', leases, approvalId }, hint);
}

export function denied(answer: Decided, { code, params }: Failure, hint = ''): void {
  const error = { code, params, ...describeFailure({ code, params } as Failure) };
  assert.deepEqual(ok(answer), { decision: 'deny', error }, hint);
}

export const capReached = (limit: number, resetsAt = at(MIDNIGHT)): Failure => ({
  code: 'capReached',
  params: { cap: 'toolCallsPerDay', limit, resetsAt },
});
export const noApproval = (
  previous: 'none' | 'denied' | 'expired' | 'used',
  callId = 'call_1',
): Failure => ({
  code: 'approvalRequired',
  params: { actionClass: 'destructive', approvers: [...EDITORS], previous, callId },
});
export const unresolved = (
  reason: Extract<Failure, { code: 'principalUnresolved' }>['params']['reason'],
): Failure => ({ code: 'principalUnresolved', params: { reason } });

/** One event a client reports. */
export const report = (clientEventId: Id, over: object = {}) =>
  ({
    clientEventId,
    kind: 'turn.ended',
    data: {},
    subagentId: null,
    correlationId: 'unknown',
    causationId: null,
    model: 'unknown',
    ...over,
  }) as ReportedEvent;

export const send = (
  room: Room,
  { token }: Person,
  session: Id | undefined,
  ...list: ReportedEvent[]
) => call(room, 'POST /v1/events', { token, headers: as(session), body: { events: list } });

// Leases and approvals.

type LeaseClaim = RequestOf<'POST /v1/leases'>;

export const claim = (
  room: Room,
  { token }: Person,
  headers: ReturnType<typeof as>,
  globs: string[],
  over: Omit<LeaseClaim, 'globs'> = {},
) => call(room, 'POST /v1/leases', { token, headers, body: { globs, ...over } });
export const release = (room: Room, { token }: Person, id: Id, headers = as()) =>
  call(room, 'DELETE /v1/leases/{id}', { token, id, headers });
export const breakLease = (room: Room, { token }: Person, id: Id, approvalId?: Id, by = as()) => {
  const body = approvalId === undefined ? {} : { approvalId };
  return call(room, 'POST /v1/leases/{id}/break', { token, id, body, headers: by });
};
export const leasesOf = async (room: Room, { token }: Person): Promise<Lease[]> =>
  ok(await call(room, 'GET /v1/leases', { token })).items;

export const ask = (
  room: Room,
  { token }: Person,
  body: RequestOf<'POST /v1/approvals'>,
  headers = as(),
) => call(room, 'POST /v1/approvals', { token, headers, body });
export const settle = (
  room: Room,
  { token }: Person,
  id: Id,
  decision: 'approved' | 'denied' = 'approved',
  headers = as(),
) => call(room, 'POST /v1/approvals/{id}/decision', { token, id, headers, body: { decision } });

/** Changes the rule of the room for one class of actions. */
export function setRule(room: Room, actionClass: ActionClass, rule: Partial<ApprovalRule>): void {
  room.store().write((tx) => {
    const { settings } = tx.room() ?? assert.fail('no room');
    const { approvalPolicy: policy } = settings;
    const approvalPolicy = { ...policy, [actionClass]: { ...policy[actionClass], ...rule } };
    tx.saveSettings({ ...settings, approvalPolicy });
  });
}

// The log.

/** Who did what, and in which channel. */
export const deeds = (list: RoomEvent[]) =>
  list.map(({ actor_id, on_behalf_of, channel, kind, data }) => [
    ...[actor_id, on_behalf_of, channel],
    ...[kind, data],
  ]);

/** The events that `work` adds. */
export async function added(room: Room, work: () => unknown): Promise<RoomEvent[]> {
  const before = events(room).length;
  await work();
  return events(room).slice(before);
}
export const kinds = (list: RoomEvent[]) => list.map(({ kind }) => kind);

/** An event without its id and hashes, which `events` checks. */
export function told({ event_id: _id, prev_hash: _prev, hash: _hash, ...rest }: RoomEvent) {
  return rest;
}

/** `person call hash day` of every counted call, sorted. */
export const counted = (room: Team): string[] => {
  const names = new Map(
    (['owner', 'ana', 'ben', 'kim'] as const).map((name) => [room[name].id, name]),
  );
  return room
    .raw()
    .prepare('select member_id, call_id, call_hash, day from counted_calls')
    .all()
    .map(({ member_id, call_id, call_hash, day }) =>
      [names.get(String(member_id)), call_id, String(call_hash).at(-1), day].join(' '),
    )
    .sort();
};
