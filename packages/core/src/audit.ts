/**
 * KC-122. The audit: which changes in git history the event log does not explain (brief §9, D-123).
 *
 * Purity: pure.
 * Reads: only its arguments.
 *
 * The caller gives the whole log, read as an owner or operator, with its chain already checked.
 */
import { LIMITS } from './api.ts';
import { type LeaseEventData, type RoomEvent, TOOL_ACTIONS } from './events.ts';
import { type Parts, partsMeet, readGlob, readPath } from './glob.ts';
import type { Id, RepoGlob, RepoPath, Timestamp, Unknown } from './ids.ts';
import type { HumanPrincipal, Principal } from './principals.ts';
import { parseTime } from './time.ts';

/** How far the clocks of a member and of the server may differ. */
export const AUDIT_SLACK_MS = 5 * 60_000;
/** Git cuts its times to whole seconds. */
const GIT_STEP_MS = 1_000;

/** No name or email: koalacode does not know which git author is which member. */
export interface AuditCommit {
  sha: string;
  /** All of them, also those that are not in the list: the audit has to know that history is missing. */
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
  /**
   * From the newest event about it at that time: who it was kept for if it was pending, else on whose
   * behalf it was held. `unknown` when the log names the lease only as it ends.
   */
  holder: HumanPrincipal | Unknown;
}

/**
 * - `clock`: a call fits only if the clocks differ, and may belong to the commit before or after.
 * - `missing-history`: a call may belong to an older commit that is not in the list.
 * - `before-log`: the commit was authored before the log starts.
 * - `path-too-deep`: no event can name a path with so many parts.
 */
export type AuditUnknown = 'clock' | 'missing-history' | 'before-log' | 'path-too-deep';

export type AuditFinding = { sha: string; path: RepoPath } & (
  | { status: 'attributed'; source: AuditSource }
  | { status: 'offline'; source: AuditSource; othersLeases: AuditLease[] }
  | { status: 'unknown'; reason: AuditUnknown }
  | {
      status: 'unattributed';
      leases: AuditLease[];
      /** Allowed calls in the window that could not name their paths. */
      commands: number;
      /** The window began before the log, so older writes and leases may be missing. */
      partial: boolean;
    }
);

export interface AuditReport {
  /** In the order of the commits, and of the paths in each. */
  findings: AuditFinding[];
  counts: Record<AuditFinding['status'], number>;
}

/**
 * The first commit that can't be read, or events that can't. `duplicate` is a hash given twice. `sha` is
 * `null` when the commit has no readable one.
 */
export type AuditRefusal =
  | {
      ok: false;
      code: 'invalidCommit';
      sha: string | null;
      reason: 'bad-time' | 'duplicate' | 'unreadable';
    }
  | { ok: false; code: 'invalidEvents' };

interface Commit {
  sha: string;
  parents: readonly string[];
  authored: number;
  committed: number;
  /**
   * When the newest commit up to this one that lacks a parent was made. What is older may be missing.
   * Not when it was authored: a rebase keeps that time, and its new parents can be younger.
   */
  gap: number;
}

/** One spelling-independent path, with every change to it. */
interface Place {
  parts: Parts;
  /** The keys of the folders above it, the repository itself first, and its own key last. */
  keys: string[];
  changes: Change[];
}

interface Change {
  commit: Commit;
  path: RepoPath;
  /** `null` when the path is too deep. */
  place: Place | null;
  /** When the newest ancestor that changed the same place was authored. */
  since: number;
}

interface Window {
  from: number;
  to: number;
}

/** An event at the time that counts for it. */
interface Moment {
  at: number;
  /** Its place in the log. */
  index: number;
  event: RoomEvent;
}

/** A time in which a lease kept its fence, holder and globs. Both ends belong to it. */
interface Span extends AuditLease, Window {
  index: number;
  globs: readonly RepoGlob[];
}

interface GlobSpans {
  parts: Parts;
  spans: Span[];
}

interface Log {
  /** `null` when the log is empty. */
  start: number | null;
  writes: Map<string, Moment[]>;
  outcomes: Map<string, Moment[]>;
  /** The times of the allowed calls that could not name their paths. */
  commands: number[];
  /** By the key of the folder that the glob starts with. */
  leases: Map<string, GlobSpans[]>;
}

export function audit(
  commits: readonly AuditCommit[],
  events: readonly RoomEvent[],
): { ok: true; value: AuditReport } | AuditRefusal {
  let changes: Change[];
  try {
    const history = readCommits(commits);
    if ('ok' in history) return history;
    changes = readChanges(commits, history);
  } catch {
    return { ok: false, code: 'invalidCommit', sha: null, reason: 'unreadable' };
  }
  try {
    if (!Array.isArray(events) || !events.every(isReadable)) {
      return { ok: false, code: 'invalidEvents' };
    }
    return { ok: true, value: compare(changes, readLog(events)) };
  } catch {
    return { ok: false, code: 'invalidEvents' };
  }
}

function compare(changes: Change[], log: Log): AuditReport {
  const spans = new Map<Place, Span[]>();
  const counts: AuditReport['counts'] = { attributed: 0, offline: 0, unknown: 0, unattributed: 0 };
  const findings = changes.map((change) => {
    const finding = judge(change, log, (place) => {
      const known = spans.get(place) ?? spansOn(place, log);
      spans.set(place, known);
      return known;
    });
    counts[finding.status]++;
    return finding;
  });
  return { findings, counts };
}

function judge(change: Change, log: Log, spansAt: (place: Place) => Span[]): AuditFinding {
  const { commit, path, place, since } = change;
  const found = { sha: commit.sha, path };
  if (place === null) return { ...found, status: 'unknown', reason: 'path-too-deep' };
  const start = Math.min(since, commit.committed);
  const slack = { from: start - AUDIT_SLACK_MS, to: commit.committed + AUDIT_SLACK_MS };
  const exact = { from: start + GIT_STEP_MS, to: commit.committed + GIT_STEP_MS - 1 };
  const sure = { from: Math.max(exact.from, commit.gap + GIT_STEP_MS), to: exact.to };

  const write = newestOn(log.writes, place, sure);
  if (write) return { ...found, status: 'attributed', source: sourceOf(write) };
  const outcome = newestOn(log.outcomes, place, sure);
  if (outcome) {
    const source = sourceOf(outcome);
    const others = spansAt(place).filter((span) => span.holder !== source.onBehalfOf);
    const othersLeases = leasesIn(others, { from: outcome.at, to: outcome.at });
    return { ...found, status: 'offline', source, othersLeases };
  }
  const calls = [log.writes, log.outcomes];
  if (calls.some((moments) => newestOn(moments, place, exact))) {
    return { ...found, status: 'unknown', reason: 'missing-history' };
  }
  if (calls.some((moments) => newestOn(moments, place, slack))) {
    return { ...found, status: 'unknown', reason: 'clock' };
  }
  if (log.start === null || commit.authored < log.start) {
    return { ...found, status: 'unknown', reason: 'before-log' };
  }
  return {
    ...found,
    status: 'unattributed',
    leases: leasesIn(spansAt(place), slack),
    commands:
      countUntil(log.commands, slack.to, itself) -
      countUntil(log.commands, slack.from, itself, false),
    partial: start < log.start,
  };
}

function sourceOf({ event }: Moment): AuditSource {
  return { eventId: event.event_id, actor: event.actor_id, onBehalfOf: event.on_behalf_of };
}

// Git history

function readCommits(commits: readonly AuditCommit[]): Map<string, Commit> | AuditRefusal {
  const read = new Map<string, Commit>();
  for (const { sha, parents, authoredAt, committedAt, paths } of commits) {
    if (typeof sha !== 'string' || !isTexts(parents) || !isTexts(paths)) {
      const known = typeof sha === 'string' ? sha : null;
      return { ok: false, code: 'invalidCommit', sha: known, reason: 'unreadable' };
    }
    if (read.has(sha)) return { ok: false, code: 'invalidCommit', sha, reason: 'duplicate' };
    const [authored, committed] = [parseTime(authoredAt), parseTime(committedAt)];
    if (authored === null || committed === null) {
      return { ok: false, code: 'invalidCommit', sha, reason: 'bad-time' };
    }
    read.set(sha, { sha, parents, authored, committed, gap: Number.NEGATIVE_INFINITY });
  }
  return read;
}

function isTexts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((one) => typeof one === 'string');
}

function readChanges(commits: readonly AuditCommit[], history: Map<string, Commit>): Change[] {
  const places = new Map<string, Place>();
  const changes: Change[] = [];
  for (const { sha, paths } of commits) {
    const commit = history.get(sha);
    if (!commit) continue;
    for (const path of new Set(paths)) {
      const change: Change = { commit, path, place: null, since: Number.NEGATIVE_INFINITY };
      changes.push(change);
      if (path.split('/', LIMITS.pathParts + 1).length > LIMITS.pathParts) continue;
      const parts = readPath(path);
      const key = keyOf(parts);
      const place = places.get(key) ?? { parts, keys: keysOf(parts), changes: [] };
      places.set(key, place);
      change.place = place;
      place.changes.push(change);
    }
  }
  setStarts(history, places);
  return changes;
}

/** Sets `gap` of every commit, and `since` of every change, with one pass over the history for each place that changed twice. */
function setStarts(history: Map<string, Commit>, places: Map<string, Place>): void {
  const order = parentsFirst(history);
  const ranks = new Map(order.map((commit, rank) => [commit, rank]));
  const parents = order.map((commit, rank) =>
    parentsOf(commit, history)
      .map((parent) => ranks.get(parent) ?? rank)
      // Only a cycle has a parent that comes later.
      .filter((parent) => parent < rank),
  );
  for (const [rank, commit] of order.entries()) {
    if (commit.parents.some((sha) => !history.has(sha))) commit.gap = commit.committed;
    for (const parent of parents[rank] ?? []) {
      commit.gap = Math.max(commit.gap, order[parent]?.gap ?? commit.gap);
    }
  }
  for (const { changes } of places.values()) {
    if (changes.length > 1) setStartsOf(changes, ranks, parents);
  }
}

function setStartsOf(changes: Change[], ranks: Map<Commit, number>, parents: number[][]): void {
  const changed = new Map<number, Change[]>();
  for (const change of changes) addTo(changed, ranks.get(change.commit) ?? 0, change);
  let [first, last] = [parents.length, 0];
  for (const rank of changed.keys()) {
    first = Math.min(first, rank);
    last = Math.max(last, rank);
  }
  /** For each commit from `first` on, when the newest change up to and including it was authored. */
  const newest = new Float64Array(last - first + 1);
  for (let rank = first; rank <= last; rank++) {
    let since = Number.NEGATIVE_INFINITY;
    for (const parent of parents[rank] ?? []) {
      if (parent >= first) since = Math.max(since, newest[parent - first] ?? since);
    }
    const here = changed.get(rank) ?? [];
    for (const change of here) change.since = since;
    newest[rank - first] = Math.max(since, here[0]?.commit.authored ?? since);
  }
}

/** Every commit after its parents, except where a cycle makes that impossible. */
function parentsFirst(history: Map<string, Commit>): Commit[] {
  const order: Commit[] = [];
  const entered = new Set<Commit>();
  const left = new Set<Commit>();
  const stack = [...history.values()];
  for (let commit = stack.at(-1); commit; commit = stack.at(-1)) {
    if (!entered.has(commit)) {
      entered.add(commit);
      for (const parent of parentsOf(commit, history)) if (!entered.has(parent)) stack.push(parent);
      continue;
    }
    stack.pop();
    if (left.has(commit)) continue;
    left.add(commit);
    order.push(commit);
  }
  return order;
}

function parentsOf(commit: Commit, history: Map<string, Commit>): Commit[] {
  return commit.parents.flatMap((sha) => history.get(sha) ?? []);
}

// The log

/** Whether the audit can read what it needs. An event left out would make a change look unexplained. */
function isReadable(event: RoomEvent): boolean {
  const { event_id, actor_id, on_behalf_of } = event;
  if (parseTime(event.ts) === null || !isTexts([event_id, actor_id, on_behalf_of])) return false;
  if (isLeaseEvent(event)) {
    const { leaseId, fence, globs, expiresAt } = event.data;
    if (event.kind === 'lease.pending' && typeof event.data.reservedFor !== 'string') return false;
    const isKnown = typeof leaseId === 'string' && Number.isSafeInteger(fence);
    return isKnown && isTexts(globs) && parseTime(expiresAt) !== null;
  }
  if (event.kind === 'tool.decided') {
    const { decision, action, paths } = event.data;
    const isKnown = (decision === 'allow' || decision === 'deny') && TOOL_ACTIONS.includes(action);
    return isKnown && (paths === null || isTexts(paths));
  }
  if (event.kind === 'tool.completed' || event.kind === 'tool.failed') {
    const { offline, occurredAt, paths } = event.data;
    const isKnown = typeof offline === 'boolean' && parseTime(occurredAt) !== null;
    return isKnown && (paths === null || isTexts(paths));
  }
  return true;
}

function readLog(events: readonly RoomEvent[]): Log {
  const log: Log = {
    start: parseTime(events[0]?.ts),
    writes: new Map(),
    outcomes: new Map(),
    commands: [],
    leases: readLeases(events),
  };
  for (const [index, event] of events.entries()) readCall(log, event, index);
  log.commands.sort((a, b) => a - b);
  for (const moments of [...log.writes.values(), ...log.outcomes.values()]) {
    moments.sort((a, b) => a.at - b.at || a.index - b.index);
  }
  return log;
}

function readCall(log: Log, event: RoomEvent, index: number): void {
  if (event.kind === 'tool.decided') {
    const { decision, action, paths } = event.data;
    const at = parseTime(event.ts);
    if (decision !== 'allow' || at === null) return;
    if (paths === null) log.commands.push(at);
    else if (action === 'write') addPaths(log.writes, paths, { at, index, event });
  } else if (event.kind === 'tool.completed' || event.kind === 'tool.failed') {
    const { offline, occurredAt, paths } = event.data;
    const at = parseTime(occurredAt);
    if (offline && paths && at !== null) addPaths(log.outcomes, paths, { at, index, event });
  }
}

function addPaths(moments: Map<string, Moment[]>, paths: RepoPath[], moment: Moment): void {
  for (const path of paths) addTo(moments, keyOf(readPath(path)), moment);
}

/** The newest event in the window on the place or on a folder above it. */
function newestOn(moments: Map<string, Moment[]>, place: Place, window: Window): Moment | null {
  let newest: Moment | null = null;
  for (const key of place.keys) {
    const list = moments.get(key) ?? [];
    const last = list[countUntil(list, window.to, (moment) => moment.at) - 1];
    if (last && last.at >= window.from && (!newest || isNewer(last, newest))) newest = last;
  }
  return newest;
}

function isNewer(a: Moment, b: Moment): boolean {
  return a.at > b.at || (a.at === b.at && a.index > b.index);
}

// Leases

type LeaseEvent = Extract<RoomEvent, { data: LeaseEventData }>;

function isLeaseEvent(event: RoomEvent): event is LeaseEvent {
  return event.kind.startsWith('lease.');
}

function readLeases(events: readonly RoomEvent[]): Log['leases'] {
  const spans: Span[] = [];
  /** The spans of each lease since it was last free. */
  const held = new Map<Id, Span[]>();
  for (const [index, event] of events.entries()) {
    const at = parseTime(event.ts);
    if (!isLeaseEvent(event) || at === null) continue;
    const own = held.get(event.data.leaseId) ?? [];
    held.set(event.data.leaseId, own);
    const added = isEnd(event) ? endLease(own, event, at, index) : holdLease(own, event, at, index);
    if (added) spans.push(added);
    if (isEnd(event)) held.delete(event.data.leaseId);
  }
  return byFolder(spans);
}

function isEnd({ kind }: LeaseEvent): boolean {
  return kind === 'lease.released' || kind === 'lease.broken' || kind === 'lease.expired';
}

/** Ends the spans of a lease. When the log did not name it before, only its last moment is known. */
function endLease(own: Span[], event: LeaseEvent, at: number, index: number): Span | null {
  const expiry = event.kind === 'lease.expired' ? parseTime(event.data.expiresAt) : null;
  const end = expiry ?? at;
  for (const span of own) span.to = Math.min(span.to, end);
  if (own.length > 0) return null;
  // Whoever ends a lease need not be the one who had it.
  return spanOf(event, 'unknown', { from: end, to: end }, index);
}

function holdLease(own: Span[], event: LeaseEvent, at: number, index: number): Span | null {
  const holder: HumanPrincipal =
    event.kind === 'lease.pending' ? `human:${event.data.reservedFor}` : event.on_behalf_of;
  const span = spanOf(event, holder, { from: at, to: Number.POSITIVE_INFINITY }, index);
  const last = own.at(-1);
  if (last && isSame(last, span)) return null;
  if (last) last.to = at;
  own.push(span);
  return span;
}

function spanOf(event: LeaseEvent, holder: Span['holder'], window: Window, index: number): Span {
  const { leaseId, fence, globs } = event.data;
  return { leaseId, fence, holder, globs, index, ...window };
}

function isSame(a: Span, b: Span): boolean {
  return (
    a.fence === b.fence &&
    a.holder === b.holder &&
    a.globs.length === b.globs.length &&
    a.globs.every((glob, i) => glob === b.globs[i])
  );
}

function byFolder(spans: Span[]): Log['leases'] {
  const byGlob = new Map<RepoGlob, Span[]>();
  for (const span of spans) for (const glob of span.globs) addTo(byGlob, glob, span);
  const folders: Log['leases'] = new Map();
  for (const [glob, own] of byGlob) {
    const parts = readGlob(glob);
    const open = parts.findIndex((part) => part?.length !== 1);
    addTo(folders, keyOf(open === -1 ? parts : parts.slice(0, open)), { parts, spans: own });
  }
  return folders;
}

/** The spans of the leases that cover a place, in the order of the log. */
function spansOn({ keys, parts }: Place, log: Log): Span[] {
  const spans = new Set<Span>();
  for (const glob of keys.flatMap((key) => log.leases.get(key) ?? [])) {
    if (partsMeet(glob.parts, parts)) for (const span of glob.spans) spans.add(span);
  }
  return [...spans].sort((a, b) => a.index - b.index);
}

function leasesIn(spans: Span[], { from, to }: Window): AuditLease[] {
  const leases = new Map<string, AuditLease>();
  for (const span of spans) {
    if (span.from > to || span.to < from || span.from > span.to) continue;
    const { leaseId, fence, holder } = span;
    const key = JSON.stringify([leaseId, fence, holder]);
    if (!leases.has(key)) leases.set(key, { leaseId, fence, holder });
  }
  return [...leases.values()];
}

// Keys and lists

/** The same for every spelling of a path, because `readPath` and `readGlob` fold it. */
function keyOf(parts: Parts): string {
  return parts.map((part) => part?.[0] ?? '').join('/');
}

function keysOf(parts: Parts): string[] {
  return ['', ...parts.map((_, i) => keyOf(parts.slice(0, i + 1)))];
}

function addTo<K, V>(lists: Map<K, V[]>, key: K, value: V): void {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
}

const itself = (at: number): number => at;

/** How many items of a sorted list are at or before a time, or only before it. */
function countUntil<T>(
  list: readonly T[],
  time: number,
  timeOf: (item: T) => number,
  inclusive = true,
): number {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    const at = timeOf(list[middle] as T);
    if (at < time || (inclusive && at === time)) low = middle + 1;
    else high = middle;
  }
  return low;
}
