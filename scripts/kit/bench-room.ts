/**
 * KC-115. Makes the rooms that `scripts/kc bench` measures (D-119), with synthetic data.
 *
 * Purity: I/O. Writes one store in the folder it is given. Reads the clock and random bytes.
 */
import { join } from 'node:path';

import {
  type AgentClient,
  type Approval,
  type EventData,
  type EventKind,
  type Id,
  type Lease,
  LIMITS,
  type Member,
  type RepoGlob,
  SUGGESTED_SETTINGS,
  type Timestamp,
} from '../../packages/core/src/index.ts';
import { issueToken, newId } from '../../packages/server/src/access.ts';
import { record } from '../../packages/server/src/record.ts';
import { openStore, type WriteTx } from '../../packages/server/src/store/store.ts';

export interface RoomCounts {
  members: number;
  leases: number;
  approvals: number;
  /** All events of the room, with those about everything else in it. */
  events: number;
  decisions: number;
  tasks: number;
  handoffs: number;
}

export const SMALL: RoomCounts = {
  members: 2,
  leases: 0,
  approvals: 0,
  events: 200,
  decisions: 0,
  tasks: 0,
  handoffs: 0,
};
export const FULL: RoomCounts = {
  members: 10,
  leases: 200,
  approvals: 500,
  events: 20_000,
  decisions: 200,
  tasks: 200,
  handoffs: 50,
};

export const GOAL = 'Ship the harbour map before the regatta';
/** A salted hash of nothing. */
export const HASH = `hmac-sha256:${'0'.repeat(64)}`;

export interface BenchRoom {
  file: string;
  id: Id;
  /** Who runs the hooks: a contributor, or the owner when there is nobody else. */
  member: Member;
  token: string;
}

interface Person {
  member: Member;
  session: { sessionId: Id; client: AgentClient };
}

/** Milliseconds. A bench is over long before. */
const LEASE_MS = LIMITS.leaseMinutes.max * 60_000;
const later = (time: Timestamp, ms: number): Timestamp =>
  new Date(Date.parse(time) + ms).toISOString();
const range = (count: number): number[] => Array.from({ length: count }, (_, i) => i);
const human = ({ member }: Person) => `human:${member.id}` as const;
const agent = ({ session }: Person) => `agent:${session.client}:${session.sessionId}` as const;

/**
 * Makes the whole room in one transaction. `held` has the globs of more leases: first those of the
 * member who runs the hooks, then those of each one after.
 */
export function makeRoom(folder: string, counts: RoomCounts, held: RepoGlob[][] = []): BenchRoom {
  const file = join(folder, 'room.db');
  const opened = openStore({ file, clock: () => new Date() });
  if (!opened.ok) throw new Error(`could not make a room: ${opened.code}`);
  try {
    return { file, ...opened.value.write((tx) => fill(tx, counts, held)) };
  } finally {
    opened.value.close();
  }
}

function fill(tx: WriteTx, counts: RoomCounts, held: RepoGlob[][]): Omit<BenchRoom, 'file'> {
  const id = newId('r');
  tx.createRoom({
    id,
    settings: {
      ...SUGGESTED_SETTINGS,
      roomName: 'Harbour app',
      retention: { events: { keep: 'days', days: 30 }, content: { keep: 'until-deleted' } },
    },
  });
  const people = range(counts.members).map((index) => addPerson(tx, index));
  const owner = people[0];
  if (owner === undefined) throw new Error('a room needs a member');
  /** Everybody in turn. */
  const by = (index: number): Person => people[index % people.length] ?? owner;

  let events = 0;
  const log = <K extends EventKind>(person: Person, kind: K, data: EventData[K]) => {
    events += 1;
    const { member, session } = person;
    const actor = {
      principal: agent(person),
      onBehalfOf: human(person),
      memberId: member.id,
      sessionId: session.sessionId,
    };
    const context = {
      version: '1.0',
      client: session.client,
      sessionId: session.sessionId,
      subagentId: null,
      correlationId: 'unknown' as const,
      causationId: null,
      model: 'unknown',
    };
    record(tx, { actor, context }, kind, data);
  };
  /** Who wrote an item. */
  const author = (person: Person) => ({
    createdBy: agent(person),
    onBehalfOf: human(person),
    createdAt: tx.now,
  });

  log(owner, 'room.created', { roomId: id });
  for (const person of people) {
    const { id: memberId, role } = person.member;
    log(person, 'member.joined', { memberId, role });
  }
  // For the check of the brief. It has no event, so that the counts are those that were asked for.
  tx.memory.saveGoal({ ...author(owner), text: GOAL });

  const globs = range(counts.leases).map((index) => [
    `packages/part-${index}/src/**`,
    `packages/part-${index}/test/*.test.ts`,
  ]);
  const leases = [
    ...globs.map((each, index) => ({ person: by(index), globs: each })),
    ...held.flatMap((each, index) =>
      inLeases(each).map((some) => ({ person: by(index + 1), globs: some })),
    ),
  ].map(({ person, globs }, index) => ({
    person,
    lease: leaseOf(person, globs, index + 1, tx.now),
  }));
  if (leases.length > 0) {
    const changed = leases.map(({ lease }) => lease);
    tx.applyLeases({ changed, ended: [], lastFence: leases.length });
  }
  for (const { person, lease } of leases) {
    const { id: leaseId, globs, fence, expiresAt } = lease;
    log(person, 'lease.granted', { leaseId, globs, fence, expiresAt });
  }

  for (const index of range(counts.approvals)) {
    const person = by(index);
    const approval = approvalOf(person, human(by(index + 1)), index, tx.now);
    tx.addApproval(approval);
    const { id: approvalId, subject, expiresAt } = approval;
    log(person, 'approval.requested', { approvalId, subject, expiresAt });
  }

  for (const index of range(counts.decisions)) {
    const person = by(index);
    const decision = {
      ...author(person),
      id: newId('d'),
      title: `Decision ${index} about the map`,
      text: 'Tiles come from the cache first, and from the quay server when they are older than a day.',
      supersedes: null,
    };
    tx.memory.addDecision(decision);
    log(person, 'decision.recorded', { decisionId: decision.id, supersedes: null });
  }

  for (const index of range(counts.tasks)) {
    const person = by(index);
    const task = {
      ...author(person),
      id: newId('t'),
      title: `Task ${index} for the map`,
      text: 'Draw the berths of this pier, with their depth at low tide.',
      state: (['open', 'in-progress', 'done'] as const)[index % 3] ?? 'open',
      assigneeId: by(index + 1).member.id,
      globs: [`packages/task-${index}/**`],
      branch: `berths-${index}`,
      updatedAt: tx.now,
    };
    tx.memory.addTask(task);
    log(person, 'task.created', { taskId: task.id, assigneeId: task.assigneeId });
  }

  for (const index of range(counts.handoffs)) {
    const person = by(index);
    const to = { memberId: by(index + 1).member.id, client: null };
    const handoff = {
      ...author(person),
      id: newId('h'),
      to,
      channel: 'shared' as const,
      state: 'open' as const,
      draftedBy: 'agent' as const,
      done: 'The piers are drawn, and their tests pass.',
      remaining: 'The depths are missing.',
      openQuestions: 'Which tide table do we use?',
      taskId: null,
      branch: `depths-${index}`,
      commit: null,
      worktree: null,
      leaseIds: [],
      acceptedAt: null,
    };
    tx.memory.addHandoff(handoff);
    const sent = { handoffId: handoff.id, toMemberId: to.memberId, toClient: null, leaseIds: [] };
    log(person, 'handoff.posted', sent);
  }

  if (events > counts.events) throw new Error(`the room needs at least ${events} events`);
  // The rest is what tool calls leave behind.
  for (let index = 0; events < counts.events; index += 1) {
    addCall(tx, by(index), `call_${index}`, (person, kind, data) => {
      if (events < counts.events) log(person, kind, data);
    });
  }

  const { member } = by(1);
  return { id, member, token: issueToken(tx, member.id).token };
}

function addPerson(tx: WriteTx, index: number): Person {
  const member: Member = {
    id: newId('m'),
    name: `sailor-${index}`,
    role: index === 0 ? 'owner' : 'contributor',
    state: 'active',
    caps: { toolCallsPerDay: null, approvalsPerDay: null },
    joinedAt: tx.now,
  };
  const client: AgentClient = index % 2 === 0 ? 'claude-code' : 'codex';
  const session = { sessionId: `s_sailor_${index}`, client };
  tx.addMember(member);
  tx.addSession({ ...session, memberId: member.id, ended: false });
  return { member, session };
}

function addCall(
  tx: WriteTx,
  person: Person,
  callId: Id,
  log: <K extends EventKind>(person: Person, kind: K, data: EventData[K]) => void,
): void {
  const call = { callId, toolName: 'Bash', paths: null };
  tx.countCall({ memberId: person.member.id, callId, callHash: HASH });
  log(person, 'tool.decided', {
    ...call,
    callHash: HASH,
    action: 'execute',
    outsideRepo: false,
    destructive: null,
    decision: 'allow',
    code: null,
    leaseIds: [],
    approvalId: null,
  });
  log(person, 'tool.completed', { ...call, durationMs: 40, offline: false, occurredAt: tx.now });
}

const leaseOf = (person: Person, globs: RepoGlob[], fence: number, now: Timestamp): Lease => ({
  id: newId('l'),
  globs,
  state: 'live',
  holder: agent(person),
  memberId: person.member.id,
  reservedFor: null,
  fence,
  taskId: null,
  grantedAt: now,
  expiresAt: later(now, LEASE_MS),
});

/** One in five still waits for an answer. */
function approvalOf(
  person: Person,
  decidedBy: `human:${Id}`,
  index: number,
  now: Timestamp,
): Approval {
  const isPending = index % 5 === 0;
  return {
    id: newId('a'),
    subject: { actionClass: 'protected-path', paths: [`.github/workflows/pier-${index}.yml`] },
    callHash: null,
    state: isPending ? 'pending' : index % 5 === 1 ? 'denied' : 'approved',
    requestedBy: agent(person),
    onBehalfOf: human(person),
    requestedAt: now,
    expiresAt: later(now, LIMITS.approvalHours * 3_600_000),
    decidedBy: isPending ? null : decidedBy,
    decidedAt: isPending ? null : now,
    soleHumanSelfApproval: false,
  };
}

const inLeases = (globs: RepoGlob[]): RepoGlob[][] =>
  range(Math.ceil(globs.length / LIMITS.leaseGlobs)).map((index) =>
    globs.slice(index * LIMITS.leaseGlobs, (index + 1) * LIMITS.leaseGlobs),
  );

/**
 * The slowest claim that was found, as long as a claim may be: each glob fits 25 parts of a held glob,
 * from each place where it can start, and then fails at its last part.
 */
const dearGlob = (index: number): RepoGlob =>
  `**/${'*a/'.repeat(25)}-${String(index).padStart(2, '0')}`;
export const DEAREST_CLAIM: readonly RepoGlob[] = range(
  Math.floor(LIMITS.claimGlobs / dearGlob(0).length),
).map(dearGlob);
/** The longest glob with parts of one character. The number at its end makes each a different one. */
const heldGlob = (index: number): RepoGlob =>
  `${'a/'.repeat(LIMITS.pathParts - 1)}${index.toString(36).padStart(2, '0')}`;

/** A room for `DEAREST_CLAIM`, where others hold at most this many characters of globs. */
export function makeDearestRoom(folder: string, heldGlobs: number): BenchRoom {
  const size = heldGlob(0).length;
  const each = Math.floor(LIMITS.memberGlobs / size);
  const globs = range(Math.floor(heldGlobs / size)).map(heldGlob);
  const holders = range(Math.ceil(globs.length / each));
  const held = holders.map((index) => globs.slice(index * each, (index + 1) * each));
  // The member who claims holds nothing, and the owner neither.
  return makeRoom(folder, { ...SMALL, members: held.length + 2 }, [[], ...held]);
}
