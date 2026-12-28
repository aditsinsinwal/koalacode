/**
 * KC-103. KC-150. The arbiter: who gets a contested lease, task or approval, and who may write (D-104).
 *
 * Purity: pure.
 * Reads: only its arguments. The current time and new ids are arguments too.
 *
 * Requests are validated before they get here. The store applies one answer at a time, all or nothing,
 * so of two people who ask at once, the second is judged by what the first one got.
 */
import { LIMITS } from './api.ts';
import type { Approval } from './approvals.ts';
import type { ErrorCode, ErrorParams, Failure } from './errors.ts';
import {
  globKey,
  normaliseGlob,
  type Parts,
  partsAbove,
  partsMeet,
  readGlob,
  readPath,
} from './glob.ts';
import type { Id, RepoGlob, RepoPath, Timestamp } from './ids.ts';
import type { Lease, LeaseProof } from './leases.ts';
import { AGENT_CLIENTS, type AgentPrincipal, type HumanPrincipal } from './principals.ts';
import type { Result } from './result.ts';
import { parseTime } from './time.ts';

/** Who asks. A sub-agent uses its session's principal. */
export interface Claimant {
  principal: HumanPrincipal | AgentPrincipal;
  memberId: Id;
}

export interface LeaseTable {
  /** May include expired leases. */
  leases: readonly Lease[];
  /** The highest fence ever granted in the room. */
  lastFence: number;
  /** Member ids and names. A missing name is reported as `unknown`. */
  names: ReadonlyMap<Id, string>;
  now: Timestamp;
}

/** What the store must write, all or nothing. In the order of the fences before the change. */
export interface LeaseChange {
  changed: Lease[];
  ended: Id[];
  lastFence: number;
}

export interface LeaseClaim {
  /** Used if a new lease is made. */
  leaseId: Id;
  globs: readonly RepoGlob[];
  minutes?: number;
  taskId?: Id;
}

export type ClaimOutcome = 'granted' | 'renewed' | 'taken-over';

/** Below every fence: the claimant has no lease yet, so every pending lease counts as newer. */
const NO_FENCE = 0;

function refuse<C extends ErrorCode>(code: C, params: ErrorParams[C]) {
  return { ok: false as const, code, params };
}
const badTime = () => refuse('invalidInput', { field: 'now', problem: 'bad-format' });
const noItem = () => refuse('notFound', { what: 'item' });

// Time. Valid timestamps all have one form, so their text sorts by time.

function minutesAfter(now: Timestamp, minutes: number): Timestamp {
  return new Date(Date.parse(now) + minutes * 60_000).toISOString();
}

/** How an end time is extended: the latest one counts, so nothing is cut short. */
function latestEnd(end: Timestamp, leases: readonly Lease[]): Timestamp {
  return [end, ...leases.map(({ expiresAt }) => expiresAt)].sort().at(-1) ?? end;
}

// Leases.

/** The leases that have not expired, lowest fence first. */
function currentLeases({ leases, now }: LeaseTable): Lease[] {
  return leases.filter((lease) => lease.expiresAt > now).sort((a, b) => a.fence - b.fence);
}

/** Worked out once for each request, because there can be many leases and many paths. */
type Current = Pick<LeaseTable, 'names'> & { current: readonly Lease[] };

const isAgent = ({ principal }: Claimant): boolean => principal.startsWith('agent:');
const defaultMinutes = (claimant: Claimant): number =>
  isAgent(claimant) ? LIMITS.leaseMinutes.default : LIMITS.pendingLeaseMinutes;

const nameOf = (names: ReadonlyMap<Id, string>, memberId: Id): string =>
  names.get(memberId) ?? 'unknown';

const reservedMember = (lease: Lease): Id =>
  lease.state === 'pending' && lease.reservedFor !== null ? lease.reservedFor : lease.memberId;

/**
 * Works out each answer once, for a request that compares the same globs many times. Make a new one
 * for every request, so that nothing is remembered between them.
 */
function once<T>(answer: (glob: RepoGlob) => T): (glob: RepoGlob) => T {
  const known = new Map<RepoGlob, T>();
  return (glob) => {
    const value = known.get(glob) ?? answer(glob);
    known.set(glob, value);
    return value;
  };
}

type ReadGlob = (glob: RepoGlob) => Parts;

const leasesOverlap = (a: Lease, b: Lease, read: ReadGlob): boolean =>
  a.globs.some((x) => b.globs.some((y) => partsMeet(read(x), read(y))));

/** Who may use a lease: its holder while it is live, and the person it is kept for while pending. */
function isYours(lease: Lease, { principal, memberId }: Claimant): boolean {
  return lease.state === 'live' ? lease.holder === principal : reservedMember(lease) === memberId;
}

/** What blocks a lease with this fence: others' live leases, and newer ones kept for others. */
function blocks(lease: Lease, claimant: Claimant, fence: number): boolean {
  return !isYours(lease, claimant) && (lease.state === 'live' || lease.fence > fence);
}

/** How a glob meets a request: on the same paths, only below the path written to, or not at all. */
type Contact = 'same' | 'below' | 'none';

/** The blocking lease with the lowest fence, as a refusal. */
function findConflict(
  { names, current }: Current,
  claimant: Claimant,
  fence: number,
  contact: (glob: RepoGlob) => Contact,
) {
  for (const lease of current) {
    const met = lease.globs
      .map((glob) => ({ glob, how: contact(glob) }))
      .filter(({ how }) => how !== 'none');
    // Your lease on a folder says nothing about the files below it, so there its fence doesn't help.
    if (!met.some(({ how }) => blocks(lease, claimant, how === 'below' ? NO_FENCE : fence))) {
      continue;
    }
    return refuse('leaseConflict', {
      globs: met.map(({ glob }) => glob),
      holderName: nameOf(names, reservedMember(lease)),
      holderClient:
        lease.state === 'live'
          ? (AGENT_CLIENTS.find((client) => lease.holder.startsWith(`agent:${client}:`)) ?? null)
          : null,
      expiresAt: lease.expiresAt,
    });
  }
  return null;
}

function findGlobConflict(
  table: LeaseTable,
  claimant: Claimant,
  fence: number,
  globs: readonly RepoGlob[],
) {
  const asked = globs.map(readGlob);
  const current = { names: table.names, current: currentLeases(table) };
  return findConflict(current, claimant, fence, (glob) => {
    const theirs = readGlob(glob);
    return asked.some((parts) => partsMeet(theirs, parts)) ? 'same' : 'none';
  });
}

// Changes. While one is worked out, a lease that has ended is a lease without globs.

const ended = (lease: Lease): Lease => ({ ...lease, globs: [] });

/** Puts the updated leases in the place of the old ones, and new ones last. */
function replace(leases: readonly Lease[], updates: readonly Lease[]): Lease[] {
  const byId = new Map(updates.map((lease) => [lease.id, lease]));
  const known = new Set(leases.map(({ id }) => id));
  return [
    ...leases.map((lease) => byId.get(lease.id) ?? lease),
    ...updates.filter(({ id }) => !known.has(id)),
  ];
}

function changeBetween(
  before: readonly Lease[],
  after: readonly Lease[],
  lastFence: number,
): LeaseChange {
  const untouched = new Set(before);
  const touched = after.filter((lease) => !untouched.has(lease));
  return {
    changed: touched.filter(({ globs }) => globs.length > 0),
    ended: touched.filter(({ globs }) => globs.length === 0).map(({ id }) => id),
    lastFence,
  };
}

/** The fields of a lease that the claimant gets now: live for an agent, waiting for a person. */
function grantTo(claimant: Claimant, now: Timestamp) {
  const { principal: holder, memberId } = claimant;
  return isAgent(claimant)
    ? { state: 'live' as const, holder, memberId, reservedFor: null, grantedAt: now }
    : { state: 'pending' as const, holder, memberId, reservedFor: memberId, grantedAt: now };
}

function keepFor(lease: Lease, memberId: Id, now: Timestamp): Lease {
  const expiresAt = minutesAfter(now, LIMITS.pendingLeaseMinutes);
  return { ...lease, state: 'pending', reservedFor: memberId, expiresAt };
}

/**
 * How globs move: `taker` gets its globs from its holder's other live leases, and ends no sooner than
 * they do. A person holds no live lease, so nothing moves for them.
 */
function moveGlobs(leases: readonly Lease[], taker: Lease): { taker: Lease; givers: Lease[] } {
  const taken = new Set(taker.globs.map(globKey));
  const isTaken = (glob: RepoGlob): boolean => taken.has(globKey(glob));
  const givers = leases.filter(
    (lease) =>
      lease.id !== taker.id &&
      lease.state === 'live' &&
      lease.holder === taker.holder &&
      lease.globs.some(isTaken),
  );
  return {
    taker: { ...taker, expiresAt: latestEnd(taker.expiresAt, givers) },
    givers: givers.map((lease) => ({
      ...lease,
      globs: lease.globs.filter((glob) => !isTaken(glob)),
    })),
  };
}

// Claiming, giving back and passing on.

/** Normalised, each glob once, in its first spelling and order. */
function distinctGlobs(globs: readonly RepoGlob[]): RepoGlob[] {
  const byKey = new Map<string, RepoGlob>();
  for (const glob of globs) {
    if (!byKey.has(globKey(glob))) byKey.set(globKey(glob), normaliseGlob(glob));
  }
  return [...byKey.values()];
}

function sameGlobs(a: readonly RepoGlob[], b: readonly RepoGlob[]): boolean {
  const [left, right] = [new Set(a.map(globKey)), new Set(b.map(globKey))];
  return left.size === right.size && [...left].every((key) => right.has(key));
}

/** Claims globs: renews or takes over a lease with exactly these globs, or else makes a new one. */
export function claimLease(
  table: LeaseTable,
  claimant: Claimant,
  claim: LeaseClaim,
): Result<
  LeaseChange & { lease: Lease; outcome: ClaimOutcome },
  Failure<'leaseConflict' | 'invalidInput'>
> {
  const { now, lastFence } = table;
  if (parseTime(now) === null) return badTime();
  const globs = distinctGlobs(claim.globs);
  const before = currentLeases(table);
  const matching = before.filter(
    (lease) => isYours(lease, claimant) && sameGlobs(lease.globs, globs),
  );
  const match = matching.find((lease) => lease.state === 'live') ?? matching.at(-1);
  const conflict = findGlobConflict(table, claimant, match?.fence ?? NO_FENCE, globs);
  if (conflict !== null) return conflict;

  const end = minutesAfter(now, claim.minutes ?? defaultMinutes(claimant));
  const taskId = claim.taskId ?? match?.taskId ?? null;
  const finish = (outcome: ClaimOutcome, updates: Lease[], lease: Lease, fence: number) => ({
    ok: true as const,
    value: { ...changeBetween(before, replace(before, updates), fence), lease, outcome },
  });

  if (match !== undefined && (match.state === 'live' || !isAgent(claimant))) {
    const lease = { ...match, taskId, expiresAt: latestEnd(end, [match]) };
    return finish('renewed', [lease], lease, lastFence);
  }

  const fence = lastFence + 1;
  const { taker, givers } = moveGlobs(before, {
    id: match?.id ?? claim.leaseId,
    globs: match?.globs ?? globs,
    ...grantTo(claimant, now),
    fence,
    taskId,
    expiresAt: latestEnd(end, matching),
  });
  const older = matching.filter((lease) => lease !== match).map(ended);
  const outcome = match === undefined ? 'granted' : 'taken-over';
  return finish(outcome, [...givers, ...older, taker], taker, fence);
}

/** Ends one lease if it exists and `allowed` agrees. */
function endLease(
  table: LeaseTable,
  leaseId: Id,
  allowed: (lease: Lease) => boolean,
): Result<LeaseChange, Failure<'notFound' | 'invalidInput'>> {
  if (parseTime(table.now) === null) return badTime();
  const lease = currentLeases(table).find(({ id }) => id === leaseId);
  if (lease === undefined || !allowed(lease)) return noItem();
  return { ok: true, value: changeBetween([lease], [ended(lease)], table.lastFence) };
}

/** Gives a lease back. Only the member it is reserved for can. */
export function releaseLease(
  table: LeaseTable,
  memberId: Id,
  leaseId: Id,
): Result<LeaseChange, Failure<'notFound' | 'invalidInput'>> {
  return endLease(table, leaseId, (lease) => reservedMember(lease) === memberId);
}

/** Ends anyone's lease. The caller checks the role and the approval. */
export function breakLease(
  table: LeaseTable,
  leaseId: Id,
): Result<LeaseChange, Failure<'notFound' | 'invalidInput'>> {
  return endLease(table, leaseId, () => true);
}

/** Ends a session's live leases, or keeps them for its member. */
export function endSessionLeases(
  table: LeaseTable,
  session: AgentPrincipal,
  mode: 'release' | 'pending',
): Result<LeaseChange, Failure<'invalidInput'>> {
  const { now, lastFence } = table;
  if (parseTime(now) === null) return badTime();
  const before = currentLeases(table).filter(
    (lease) => lease.state === 'live' && lease.holder === session,
  );
  const after = before.map((lease) =>
    mode === 'release' ? ended(lease) : keepFor(lease, lease.memberId, now),
  );
  return { ok: true, value: changeBetween(before, after, lastFence) };
}

/** A session hands off its own live leases, a person those of all their sessions. */
function mayHandOff(lease: Lease, claimant: Claimant): boolean {
  if (lease.state === 'live' && isAgent(claimant)) return lease.holder === claimant.principal;
  return reservedMember(lease) === claimant.memberId;
}

/**
 * Keeps leases for another member. The giver's live leases that overlap them go too, and those that
 * overlap these, because a live lease left behind would stop the recipient from accepting.
 */
export function handOffLeases(
  table: LeaseTable,
  claimant: Claimant,
  leaseIds: readonly Id[],
  toMemberId: Id,
): Result<LeaseChange, Failure<'notFound' | 'invalidInput'>> {
  const { now, lastFence } = table;
  if (parseTime(now) === null) return badTime();
  const ids = new Set(leaseIds);
  const before = currentLeases(table).filter((lease) => mayHandOff(lease, claimant));
  const listed = before.filter(({ id }) => ids.has(id));
  if (listed.length !== ids.size) return noItem();

  const read = once(readGlob);
  const moving = new Set(listed);
  // A set also visits what is added on the way, so this goes on until nothing more overlaps.
  for (const lease of moving) {
    for (const other of before) {
      if (other.state === 'live' && leasesOverlap(lease, other, read)) moving.add(other);
    }
  }
  const after = before.map((lease) =>
    moving.has(lease) ? keepFor(lease, toMemberId, now) : lease,
  );
  return { ok: true, value: changeBetween(before, after, lastFence) };
}

/** Takes over what is still pending for the claimant and not blocked. Leaves the rest out. */
export function acceptLeases(
  table: LeaseTable,
  claimant: Claimant,
  leaseIds: readonly Id[],
): Result<LeaseChange, Failure<'invalidInput'>> {
  const { now } = table;
  if (parseTime(now) === null) return badTime();
  const before = currentLeases(table);
  const end = minutesAfter(now, defaultMinutes(claimant));
  let after = before;
  let fence = table.lastFence;
  for (const lease of before) {
    const waiting = lease.state === 'pending' && isYours(lease, claimant);
    if (!waiting || !leaseIds.includes(lease.id)) continue;
    if (findGlobConflict(table, claimant, lease.fence, lease.globs) !== null) continue;
    fence += 1;
    const { taker, givers } = moveGlobs(after, {
      ...lease,
      ...grantTo(claimant, now),
      fence,
      expiresAt: latestEnd(end, [lease]),
    });
    after = replace(after, [...givers, taker]);
  }
  return { ok: true, value: changeBetween(before, after, fence) };
}

// Writing.

/** What the proofs of a request say, worked out once for all its paths. */
interface Proven extends Current {
  /** The claimant's live leases that have a good proof, by fence. */
  good: readonly Lease[];
  /** Each proof with its lease, also one that has ended. `undefined` when the table has none with that id. */
  proofs: readonly { proof: LeaseProof; lease: Lease | undefined }[];
}

const proofKey = (id: Id, fence: number): string => `${fence} ${id}`;

function prove(table: LeaseTable, claimant: Claimant, proofs: readonly LeaseProof[]): Proven {
  const current = currentLeases(table);
  const byId = new Map(table.leases.map((lease) => [lease.id, lease]));
  const fences = new Set(proofs.map(({ leaseId, fence }) => proofKey(leaseId, fence)));
  return {
    names: table.names,
    current,
    good: current.filter(
      (lease) =>
        lease.state === 'live' &&
        isYours(lease, claimant) &&
        fences.has(proofKey(lease.id, lease.fence)),
    ),
    proofs: proofs.map((proof) => ({ proof, lease: byId.get(proof.leaseId) })),
  };
}

/** The lease that lets the claimant write to one path, or why they can't. */
function checkPath(
  proven: Proven,
  claimant: Claimant,
  path: RepoPath,
  read: ReadGlob,
): Result<Lease, Failure<'staleFence' | 'leaseConflict' | 'leaseRequired'>> {
  const parts = readPath(path);
  const matches = once((glob) => partsMeet(read(glob), parts));
  const covering = proven.good.findLast((lease) => lease.globs.some(matches));
  if (covering === undefined) {
    // No proof is good for this path, so one for a lease that covers it, or is unknown, is stale.
    const stale = proven.proofs.find(
      ({ lease }) => lease === undefined || lease.globs.some(matches),
    )?.proof;
    if (stale !== undefined) {
      return refuse('staleFence', { leaseId: stale.leaseId, presented: stale.fence });
    }
  }
  const conflict = findConflict(proven, claimant, covering?.fence ?? NO_FENCE, (glob) => {
    if (matches(glob)) return 'same';
    return partsAbove(parts, read(glob)) ? 'below' : 'none';
  });
  if (conflict !== null) return conflict;
  return covering === undefined
    ? refuse('leaseRequired', { paths: [path] })
    : { ok: true, value: covering };
}

/** Whether the claimant may write to all these paths. The first path that fails decides. */
export function checkWrite(
  table: LeaseTable,
  claimant: Claimant,
  paths: readonly RepoPath[],
  proofs: readonly LeaseProof[],
): Result<
  Pick<Lease, 'id' | 'expiresAt'>[],
  Failure<'staleFence' | 'leaseConflict' | 'leaseRequired' | 'invalidInput'>
> {
  if (parseTime(table.now) === null) return badTime();
  const read = once(readGlob);
  const proven = prove(table, claimant, proofs);
  const used = new Map<Id, Timestamp>();
  const unclaimed: RepoPath[] = [];
  for (const path of new Set(paths)) {
    const answer = checkPath(proven, claimant, path, read);
    if (answer.ok) used.set(answer.value.id, answer.value.expiresAt);
    else if (answer.code === 'leaseRequired') unclaimed.push(path);
    else if (unclaimed.length === 0) return answer;
  }
  if (unclaimed.length > 0) return refuse('leaseRequired', { paths: unclaimed });
  return { ok: true, value: [...used].map(([id, expiresAt]) => ({ id, expiresAt })) };
}

// Tasks and approvals.

/** Changes who has a task, if it is free or the caller knows who has it now. */
export function claimTask(
  task: { id: Id; assigneeId: Id | null },
  change: { assigneeId: Id | null; expectedAssigneeId: Id | null },
  names: ReadonlyMap<Id, string>,
): Result<{ assigneeId: Id | null }, Failure<'alreadyClaimed'>> {
  if (task.assigneeId !== null && task.assigneeId !== change.expectedAssigneeId) {
    const assigneeName = nameOf(names, task.assigneeId);
    return refuse('alreadyClaimed', { taskId: task.id, assigneeName });
  }
  return { ok: true, value: { assigneeId: change.assigneeId } };
}

/** Records a decision on an open approval. It does not check who may decide. */
export function settleApproval(
  approval: Approval,
  decision: {
    state: 'approved' | 'denied';
    decidedBy: HumanPrincipal;
    soleHumanSelfApproval: boolean;
  },
  now: Timestamp,
): Result<Approval, Failure<'alreadyDecided' | 'invalidInput'>> {
  if (parseTime(now) === null) return badTime();
  if (approval.state !== 'pending' || approval.expiresAt <= now) {
    return refuse('alreadyDecided', { what: 'approval' });
  }
  const { state, decidedBy, soleHumanSelfApproval } = decision;
  return {
    ok: true,
    value: { ...approval, state, decidedBy, decidedAt: now, soleHumanSelfApproval },
  };
}
