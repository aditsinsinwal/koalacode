/** KC-122. What the audit reports (D-123). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AUDIT_SLACK_MS,
  type AuditCommit,
  type AuditFinding,
  type AuditLease,
  type AuditReport,
  type AuditSource,
  audit,
  type Envelope,
  type EventData,
  type EventKind,
  type RepoGlob,
  type RepoPath,
  type RoomEvent,
  type Timestamp,
  type ToolAction,
} from '../src/index.ts';
import { deepFreeze } from './helpers.ts';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const SLACK = 5 * MINUTE;
const PATH = 'src/a.ts';
const HASH = '0'.repeat(64);

/** So many hours, and milliseconds, after the log starts. */
const at = (hours: number, ms = 0): Timestamp =>
  new Date(Date.UTC(2027, 2, 4) + hours * HOUR + ms).toISOString();

function commit(sha: string, authoredAt: Timestamp, over: Partial<AuditCommit> = {}): AuditCommit {
  return { sha, parents: [], authoredAt, committedAt: authoredAt, paths: [PATH], ...over };
}

interface Who {
  id?: string;
  who?: string;
}

function event<K extends EventKind>(
  kind: K,
  ts: Timestamp,
  data: EventData[K],
  { id = 'e_other', who = 'm_ana' }: Who = {},
): RoomEvent {
  const envelope: Envelope = {
    event_id: id,
    actor_id: `agent:claude-code:s_${who}`,
    on_behalf_of: `human:${who}`,
    causation_id: null,
    correlation_id: 'unknown',
    client: 'claude-code',
    model: 'unknown',
    channel: 'shared',
    ts,
    prev_hash: HASH,
    hash: HASH,
  };
  return { ...envelope, kind, data } as RoomEvent;
}

const source = (eventId: string, who = 'm_ana'): AuditSource => ({
  eventId,
  actor: `agent:claude-code:s_${who}`,
  onBehalfOf: `human:${who}`,
});

interface Call extends Who {
  action?: ToolAction;
  paths?: RepoPath[] | null;
  decision?: 'allow' | 'deny';
  outsideRepo?: boolean;
}

function decided(ts: Timestamp, call: Call = {}): RoomEvent {
  const { action = 'write', paths = [PATH], decision = 'allow', outsideRepo = false } = call;
  const data: EventData['tool.decided'] = {
    callId: 'c_1',
    callHash: `hmac-sha256:${HASH}`,
    toolName: 'Edit',
    action,
    paths,
    outsideRepo,
    destructive: null,
    decision,
    code: decision === 'deny' ? 'leaseRequired' : null,
    leaseIds: [],
    approvalId: null,
  };
  return event('tool.decided', ts, data, call);
}

const command = (ts: Timestamp, call: Call = {}) =>
  decided(ts, { action: 'execute', paths: null, ...call });

interface Outcome extends Who {
  kind?: 'tool.completed' | 'tool.failed';
  paths?: RepoPath[] | null;
  offline?: boolean;
}

/** Happened at `occurredAt`, and reached the server at `ts`. */
function outcome(ts: Timestamp, occurredAt: Timestamp, over: Outcome = {}): RoomEvent {
  const { kind = 'tool.completed', paths = [PATH], offline = true } = over;
  const data = { callId: 'c_1', toolName: 'Edit', paths, durationMs: 5, offline, occurredAt };
  return event(kind, ts, data, over);
}

interface LeaseOptions extends Who {
  lease?: string;
  fence?: number;
  globs?: RepoGlob[];
  expiresAt?: Timestamp;
}

function leaseData(over: LeaseOptions) {
  const { lease = 'l_1', fence = 1, globs = ['src/**'], expiresAt = at(900) } = over;
  return { leaseId: lease, fence, globs, expiresAt };
}

type PlainLeaseKind = 'lease.granted' | 'lease.renewed' | 'lease.released' | 'lease.expired';
const leased = (kind: PlainLeaseKind, ts: Timestamp, over: LeaseOptions = {}) =>
  event(kind, ts, leaseData(over), over);
const pending = (ts: Timestamp, reservedFor: string, over: LeaseOptions = {}) =>
  event('lease.pending', ts, { ...leaseData(over), reservedFor }, over);
const takenOver = (ts: Timestamp, from: string, over: LeaseOptions = {}) =>
  event('lease.taken-over', ts, { ...leaseData(over), from: `agent:claude-code:s_${from}` }, over);
const broken = (ts: Timestamp, over: LeaseOptions = {}) =>
  event('lease.broken', ts, { ...leaseData(over), approvalId: 'a_1' }, over);

const held = (who: string, fence = 1, leaseId = 'l_1'): AuditLease => ({
  leaseId,
  fence,
  holder: `human:${who}`,
});

/** A log that starts at hour 0. */
const log = (...events: RoomEvent[]) => [
  event('room.created', at(0), { roomId: 'r_1' }, { id: 'e_first' }),
  ...events,
];

/** The window of `c_new` is hour 10 to hour 20. */
const OLD = commit('c_old', at(10));
const NEW = commit('c_new', at(20), { parents: ['c_old'] });
const HISTORY = [NEW, OLD];

function report(commits: readonly AuditCommit[], events: readonly RoomEvent[]): AuditReport {
  const result = audit(commits, events);
  assert.ok(result.ok, 'the audit was refused');
  return result.value;
}

/** What is said about one path of one commit, `c_new` unless told otherwise. */
function finding(
  events: readonly RoomEvent[],
  commits: readonly AuditCommit[] = HISTORY,
  sha = 'c_new',
): AuditFinding {
  const found = report(commits, events).findings.filter((one) => one.sha === sha);
  assert.equal(found.length, 1, `findings for ${sha}`);
  return found[0] as AuditFinding;
}

/** The status, with the event that explains the change or the reason why it is unknown. */
function verdict(...args: Parameters<typeof finding>): string {
  const found = finding(...args);
  if ('source' in found) return `${found.status} ${found.source.eventId}`;
  return found.status === 'unknown' ? `unknown ${found.reason}` : found.status;
}

function commandsOf(...args: Parameters<typeof finding>): number {
  const found = finding(...args);
  assert.ok(found.status === 'unattributed', `it is ${found.status}`);
  return found.commands;
}

function partialOf(...args: Parameters<typeof finding>): boolean {
  const found = finding(...args);
  assert.ok(found.status === 'unattributed', `it is ${found.status}`);
  return found.partial;
}

/** The leases listed with an unattributed change. */
function leasesOf(...events: RoomEvent[]): AuditLease[] {
  const found = finding(log(...events));
  assert.ok(found.status === 'unattributed', `it is ${found.status}`);
  return found.leases;
}

/** The leases listed when Ana changed the path offline at hour 15, synced at hour 30. */
function othersLeasesOf(...events: RoomEvent[]): AuditLease[] {
  const found = finding(log(...events, outcome(at(30), at(15), { id: 'e_offline' })));
  assert.ok(found.status === 'offline', `it is ${found.status}`);
  return found.othersLeases;
}

// Report

test('nothing in gives nothing out', () => {
  const counts = { attributed: 0, offline: 0, unknown: 0, unattributed: 0 };
  assert.deepEqual(audit([], []), { ok: true, value: { findings: [], counts } });
  assert.deepEqual(audit([], log(decided(at(1)))), { ok: true, value: { findings: [], counts } });
});

test('a commit without paths has no finding', () => {
  assert.deepEqual(report([commit('c_merge', at(5), { paths: [] })], log()).findings, []);
});

test('each status has its own fields and is counted', () => {
  const commits = [
    commit('c_4', at(20), { parents: ['c_3'], paths: ['d.ts', 'b.ts'] }),
    commit('c_3', at(19), { parents: ['c_2'], paths: ['c.ts'] }),
    commit('c_2', at(18), { parents: ['c_1'], paths: ['b.ts', 'a.ts'] }),
    commit('c_1', at(-9), { paths: ['b.ts'] }),
  ];
  const events = log(
    leased('lease.granted', at(1), { who: 'm_bea', globs: ['c.ts', 'd.ts'], fence: 7 }),
    decided(at(16), { id: 'e_write', paths: ['a.ts'], who: 'm_cal' }),
    command(at(17)),
    outcome(at(30), at(17), { id: 'e_offline', paths: ['c.ts'] }),
  );
  const leases = [held('m_bea', 7)];
  assert.deepEqual(audit(commits, events), {
    ok: true,
    value: {
      findings: [
        { sha: 'c_4', path: 'd.ts', status: 'unattributed', leases, commands: 1, partial: true },
        {
          sha: 'c_4',
          path: 'b.ts',
          status: 'unattributed',
          leases: [],
          commands: 0,
          partial: false,
        },
        {
          sha: 'c_3',
          path: 'c.ts',
          status: 'offline',
          source: source('e_offline'),
          othersLeases: leases,
        },
        {
          sha: 'c_2',
          path: 'b.ts',
          status: 'unattributed',
          leases: [],
          commands: 1,
          partial: true,
        },
        { sha: 'c_2', path: 'a.ts', status: 'attributed', source: source('e_write', 'm_cal') },
        { sha: 'c_1', path: 'b.ts', status: 'unknown', reason: 'before-log' },
      ],
      counts: { attributed: 1, offline: 1, unknown: 1, unattributed: 3 },
    },
  });
});

test('findings follow the order of the commits, whatever their age', () => {
  const order = (commits: AuditCommit[]) =>
    report(commits, log()).findings.map((one) => `${one.sha} ${one.path}`);
  const old = commit('c_old', at(10), { paths: ['z', 'a', 'm'] });
  const recent = commit('c_new', at(20), { parents: ['c_old'], paths: ['b', 'a'] });
  const [ofOld, ofRecent] = [
    ['c_old z', 'c_old a', 'c_old m'],
    ['c_new b', 'c_new a'],
  ];
  assert.deepEqual(order([recent, old]), [...ofRecent, ...ofOld]);
  assert.deepEqual(order([old, recent]), [...ofOld, ...ofRecent]);
});

test('the inputs are never changed', () => {
  const commits = deepFreeze(structuredClone(HISTORY));
  const events = deepFreeze(
    log(
      leased('lease.granted', at(1)),
      decided(at(12), { id: 'e_write' }),
      outcome(at(30), at(9), { id: 'e_offline' }),
    ),
  );
  const before = structuredClone({ commits, events });
  assert.equal(verdict(events, commits), 'attributed e_write');
  assert.deepEqual({ commits, events }, before);
});

// Window

test('the newest write in the window explains the change', () => {
  const events = log(
    decided(at(5), { id: 'e_before' }),
    decided(at(12), { id: 'e_older' }),
    decided(at(14), { id: 'e_newest', who: 'm_bea' }),
    decided(at(16), { id: 'e_elsewhere', paths: ['src/b.ts'] }),
    decided(at(25), { id: 'e_after' }),
  );
  assert.deepEqual(finding(events), {
    sha: 'c_new',
    path: PATH,
    status: 'attributed',
    source: source('e_newest', 'm_bea'),
  });
});

test('a write explains one change, not every later one', () => {
  const events = log(decided(at(9), { id: 'e_write' }));
  assert.equal(verdict(events, HISTORY, 'c_old'), 'attributed e_write');
  assert.equal(verdict(events), 'unattributed');
});

test('a call within five minutes outside the window leaves the change unknown', () => {
  assert.equal(AUDIT_SLACK_MS, SLACK);
  // Git cuts its times to whole seconds, so each commit can be up to 999 ms later than it says.
  const cases: [Timestamp, string][] = [
    [at(10, -SLACK - 1), 'unattributed'],
    [at(10, -SLACK), 'unknown clock'],
    [at(10, 999), 'unknown clock'],
    [at(10, 1_000), 'explained'],
    [at(20, 999), 'explained'],
    [at(20, 1_000), 'unknown clock'],
    [at(20, SLACK), 'unknown clock'],
    [at(20, SLACK + 1), 'unattributed'],
  ];
  for (const [ts, expected] of cases) {
    const is = (status: string) => (expected === 'explained' ? `${status} e_call` : expected);
    assert.equal(verdict(log(decided(ts, { id: 'e_call' }))), is('attributed'), ts);
    assert.equal(verdict(log(outcome(at(30), ts, { id: 'e_call' }))), is('offline'), ts);
  }
});

test('a write just before one commit does not explain the next one', () => {
  const events = log(decided(at(10, -2 * MINUTE), { id: 'e_write' }));
  assert.equal(verdict(events, HISTORY, 'c_old'), 'attributed e_write');
  assert.equal(verdict(events), 'unknown clock');
});

test('a call in the window wins over a newer one just after it', () => {
  const events = log(decided(at(15), { id: 'e_in' }), decided(at(20, MINUTE), { id: 'e_after' }));
  assert.equal(verdict(events), 'attributed e_in');
});

test('the window is open when no ancestor changed the path', () => {
  const events = log(decided(at(1), { id: 'e_write' }));
  const other = commit('c_old', at(10), { paths: ['src/b.ts', 'src'] });
  assert.equal(verdict(events, [NEW, other]), 'attributed e_write');
});

test('an ancestor further back starts the window', () => {
  const commits = [
    commit('c_new', at(20), { parents: ['c_mid'] }),
    commit('c_mid', at(15), { parents: ['c_old'], paths: ['src/b.ts'] }),
    OLD,
  ];
  assert.equal(verdict(log(decided(at(9))), commits), 'unattributed');
  assert.equal(verdict(log(decided(at(12), { id: 'e_write' })), commits), 'attributed e_write');
});

test('the newest ancestor counts through every parent and in any list order', () => {
  const commits = [
    commit('c_new', at(20), { parents: ['c_merge'] }),
    commit('c_merge', at(18), { parents: ['c_left', 'c_right'], paths: [] }),
    commit('c_right', at(16), { parents: ['c_old'] }),
    commit('c_left', at(12), { parents: ['c_old'] }),
    OLD,
  ];
  const swapped = commits.map((one) => ({ ...one, parents: one.parents.toReversed() }));
  for (const list of [commits, commits.toReversed(), swapped, swapped.toReversed()]) {
    assert.equal(verdict(log(decided(at(14))), list), 'unattributed');
    assert.equal(verdict(log(decided(at(17), { id: 'e_write' })), list), 'attributed e_write');
  }
});

test('the newest ancestor is the one authored last, not the nearest', () => {
  const commits = [
    commit('c_new', at(20), { parents: ['c_near'] }),
    commit('c_near', at(12), { parents: ['c_far'], committedAt: at(18) }),
    commit('c_far', at(16)),
  ];
  for (const list of [commits, commits.toReversed()]) {
    assert.equal(verdict(log(decided(at(14))), list), 'unattributed');
  }
});

test('a sibling branch does not narrow the window', () => {
  const side = commit('c_side', at(15), { parents: ['c_old'] });
  const events = log(decided(at(12), { id: 'e_write' }));
  for (const list of [
    [NEW, side, OLD],
    [OLD, side, NEW],
  ]) {
    assert.equal(verdict(events, list), 'attributed e_write');
  }
});

test('a rebase keeps the link between a write and its commit', () => {
  const rebased = commit('c_new', at(20), { parents: ['c_old'], committedAt: at(40) });
  const next = commit('c_next', at(50), { parents: ['c_new'] });
  const commits = [next, rebased, OLD];
  const seen = (hour: number, sha: string) =>
    verdict(log(decided(at(hour), { id: 'e_write' })), commits, sha);
  assert.equal(seen(15, 'c_new'), 'attributed e_write');
  assert.equal(seen(30, 'c_new'), 'attributed e_write');
  assert.equal(seen(41, 'c_new'), 'unattributed');
  // The next window starts when its ancestor was authored, not when it was rebased.
  assert.equal(seen(30, 'c_next'), 'attributed e_write');
  assert.equal(seen(19, 'c_next'), 'unattributed');
});

test('a call that may belong to a commit missing from the list leaves the change unknown', () => {
  const calls = (hours: number, ms = 0) => [
    log(decided(at(hours, ms), { id: 'e_call' })),
    log(outcome(at(60), at(hours, ms), { id: 'e_call' })),
  ];
  for (const events of calls(1)) assert.equal(verdict(events, [NEW]), 'unknown missing-history');
  assert.equal(verdict(log(), [NEW]), 'unattributed');

  // One of two parents is missing, and the other one still starts the window.
  const both = commit('c_new', at(20), { parents: ['c_missing', 'c_old'] });
  for (const events of calls(15)) {
    assert.equal(verdict(events, [both, OLD]), 'unknown missing-history');
  }
  assert.equal(verdict(log(decided(at(1))), [both, OLD]), 'unattributed');

  // What is missing is older than the commit that names it, whatever that one changed.
  const chain = [
    commit('c_new', at(20), { parents: ['c_mid'] }),
    commit('c_mid', at(12), { parents: ['c_missing'], paths: ['src/b.ts'] }),
  ];
  for (const events of calls(12, 999)) {
    assert.equal(verdict(events, chain), 'unknown missing-history');
  }
  assert.equal(
    verdict(log(decided(at(12, 1_000), { id: 'e_write' })), chain),
    'attributed e_write',
  );
  assert.equal(
    verdict(log(decided(at(15), { id: 'e_write' })), chain.toReversed()),
    'attributed e_write',
  );
});

test('a rebased commit with a missing parent hides what came before it was made', () => {
  // Authored at 9 and rebased at 12, onto a commit from 11 that is not in the list.
  const moved = { parents: ['c_missing'], committedAt: at(12) };
  const rebased = [commit('c_new', at(9), moved)];
  const child = [
    commit('c_new', at(20), { parents: ['c_moved'] }),
    commit('c_moved', at(9), { ...moved, paths: ['src/b.ts'] }),
  ];
  const early = { id: 'e_write' };
  for (const commits of [rebased, child]) {
    for (const events of [
      log(decided(at(10, 55 * MINUTE), early)),
      log(outcome(at(60), at(10, 55 * MINUTE), early)),
      log(decided(at(12, 999), early)),
    ]) {
      assert.equal(verdict(events, commits), 'unknown missing-history');
    }
  }
  assert.equal(verdict(log(decided(at(12, 1_000), early)), child), 'attributed e_write');
});

test('a cycle in the parents ends', () => {
  const commits = [
    commit('c_1', at(10), { parents: ['c_3'] }),
    commit('c_2', at(12), { parents: ['c_1', 'c_2'] }),
    commit('c_3', at(14), { parents: ['c_2'] }),
  ];
  const shas = report(commits, log()).findings.map((one) => one.sha);
  assert.deepEqual(shas, ['c_1', 'c_2', 'c_3']);
});

test('an ancestor authored after the commit was made counts as authored at that moment', () => {
  const late = commit('c_old', at(30));
  assert.equal(verdict(log(decided(at(20, -SLACK - 1))), [NEW, late]), 'unattributed');
  assert.equal(verdict(log(decided(at(20, -SLACK))), [NEW, late]), 'unknown clock');
  // Made at hour 40, so the ancestor is not late.
  const rebased = commit('c_new', at(20), { parents: ['c_old'], committedAt: at(40) });
  assert.equal(verdict(log(decided(at(25))), [rebased, late]), 'unattributed');
});

// Paths

test('a write on the path or a folder above it explains the change', () => {
  const cases: [string, RepoPath, boolean][] = [
    ['src/a/b.ts', 'src/a/b.ts', true],
    ['src/a/b.ts', 'src/a', true],
    ['src/a/b.ts', 'src', true],
    ['src/ab', 'src/a', false],
    ['src/a', 'src/ab', false],
    ['src/ab/c.ts', 'src/a', false],
    ['src/a', 'src/a/b.ts', false],
    ['src/a/b.ts', 'a/b.ts', false],
    // Case and Unicode form never matter, and a `*` in a path is only a character.
    ['src/a/b.ts', 'SRC/A', true],
    ['src/caf\u00e9.ts', 'src/cafe\u0301.ts', true],
    ['src/stra\u00dfe.ts', 'src/STRASSE.ts', true],
    ['src/a.ts', 'src/*', false],
    ['src/a.ts', '**', false],
    ['src/*/b.ts', 'src/*', true],
  ];
  for (const [changed, written, explained] of cases) {
    const commits = [commit('c_new', at(20), { paths: [changed] })];
    const events = log(decided(at(12), { id: 'e_write', paths: ['docs/x.md', written] }));
    const expected = explained ? 'attributed e_write' : 'unattributed';
    assert.equal(verdict(events, commits), expected, `${written} for ${changed}`);
  }
});

test('the path is reported as the commit spells it', () => {
  const commits = [commit('c_new', at(20), { paths: ['Src/A.ts'] })];
  const found = finding(log(decided(at(12))), commits);
  assert.deepEqual([found.path, found.status], ['Src/A.ts', 'attributed']);
});

test('an ancestor that spells the path in another case starts the window', () => {
  const old = commit('c_old', at(10), { paths: ['SRC/A.ts'] });
  assert.equal(verdict(log(decided(at(5))), [NEW, old]), 'unattributed');
});

test('a path given twice in a commit is reported once', () => {
  const { findings, counts } = report([commit('c_new', at(20), { paths: ['b', 'a', 'b'] })], log());
  assert.deepEqual(
    findings.map((one) => one.path),
    ['b', 'a'],
  );
  assert.equal(counts.unattributed, 2);
});

// Decisions

test('of two writes at the same time, the later one in the log is newer', () => {
  const events = log(decided(at(12), { id: 'e_z' }), decided(at(12), { id: 'e_a' }));
  assert.equal(verdict(events), 'attributed e_a');
});

test('a write that also touched something outside the repository explains a change', () => {
  const events = log(decided(at(12), { id: 'e_write', outsideRepo: true }));
  assert.equal(verdict(events), 'attributed e_write');
});

test('denied writes, reads and commands explain nothing', () => {
  const calls: Call[] = [{ decision: 'deny' }, { action: 'read' }, { action: 'execute' }];
  for (const call of calls) {
    assert.equal(verdict(log(decided(at(12), call))), 'unattributed', JSON.stringify(call));
    const events = log(decided(at(12), { id: 'e_write' }), decided(at(14), call));
    assert.equal(verdict(events), 'attributed e_write', JSON.stringify(call));
  }
});

test('allowed calls with unknown paths are counted in the window only', () => {
  const events = log(
    command(at(5)),
    command(at(10, -SLACK - 1)),
    command(at(10, -SLACK)),
    command(at(12)),
    command(at(13), { action: 'write' }),
    command(at(14), { action: 'read' }),
    command(at(20, SLACK)),
    command(at(20, SLACK + 1)),
    command(at(25)),
  );
  assert.equal(commandsOf(events), 5);
});

test('denied calls, calls with paths and outcomes are not counted', () => {
  const events = log(
    command(at(12), { decision: 'deny' }),
    command(at(13), { paths: ['src/b.ts'] }),
    command(at(14), { paths: [] }),
    outcome(at(15), at(15), { paths: null }),
    outcome(at(16), at(16), { paths: null, offline: false }),
  );
  assert.equal(commandsOf(events), 0);
});

// Offline

test('a call synced later explains a change by when it happened', () => {
  for (const kind of ['tool.completed', 'tool.failed'] as const) {
    const events = log(outcome(at(30), at(15), { id: 'e_offline', kind, who: 'm_bea' }));
    assert.deepEqual(finding(events), {
      sha: 'c_new',
      path: PATH,
      status: 'offline',
      source: source('e_offline', 'm_bea'),
      othersLeases: [],
    });
  }
  // Synced within the window, but it happened before it or after it.
  assert.equal(verdict(log(outcome(at(15), at(5)))), 'unattributed');
  assert.equal(verdict(log(outcome(at(15), at(25)))), 'unattributed');
});

test('the newest call synced later is the one that happened last', () => {
  const events = log(
    outcome(at(30), at(17), { id: 'e_last' }),
    outcome(at(31), at(13), { id: 'e_earlier' }),
  );
  assert.equal(verdict(events), 'offline e_last');
});

test('of two offline calls at the same time, the later one in the log is newer', () => {
  const events = log(
    outcome(at(30), at(15), { id: 'e_z' }),
    outcome(at(31), at(15), { id: 'e_a' }),
  );
  assert.equal(verdict(events), 'offline e_a');
});

test('an offline call on a folder above the path explains the change', () => {
  const seen = (path: RepoPath) =>
    verdict(log(outcome(at(30), at(15), { id: 'e_offline', paths: [path] })));
  assert.equal(seen('SRC'), 'offline e_offline');
  assert.equal(seen('sr'), 'unattributed');
  assert.equal(seen('src/a.ts/b'), 'unattributed');
});

test('an outcome explains nothing when it was not offline or names another path', () => {
  for (const kind of ['tool.completed', 'tool.failed'] as const) {
    for (const over of [{ offline: false }, { paths: ['src/b.ts'] }, { paths: null }]) {
      const events = log(outcome(at(15), at(15), { kind, ...over }));
      assert.equal(verdict(events), 'unattributed', JSON.stringify({ kind, ...over }));
    }
  }
});

test('a decision wins over a newer call synced later', () => {
  const events = log(decided(at(12), { id: 'e_write' }), outcome(at(30), at(18)));
  assert.equal(verdict(events), 'attributed e_write');
});

// Start of the log

test('a change authored before the log starts is unknown', () => {
  const expected = { sha: 'c_new', path: PATH, status: 'unknown', reason: 'before-log' };
  assert.deepEqual(finding(log(), [commit('c_new', at(-10))]), expected);
  const rebased = commit('c_new', at(-10), { committedAt: at(10) });
  assert.deepEqual(finding(log(), [rebased]), expected);
});

test('the log starts with its first event, of any kind', () => {
  const events = [event('turn.ended', at(15), {})];
  assert.equal(verdict(events, HISTORY, 'c_old'), 'unknown before-log');
  assert.equal(verdict(events), 'unattributed');
});

test('an unattributed change is partial when its window began before the log', () => {
  const after = (authoredAt: Timestamp, committedAt = authoredAt) => [
    NEW,
    commit('c_old', authoredAt, { committedAt }),
  ];
  assert.equal(partialOf(log()), false);
  assert.equal(partialOf(log(), after(at(-10))), true);
  assert.equal(partialOf(log(), after(at(-10), at(10))), true);
  assert.equal(partialOf(log(), [NEW]), true);
});

test('every change is unknown when the log is empty', () => {
  const { findings, counts } = report(HISTORY, []);
  const unknown = { path: PATH, status: 'unknown', reason: 'before-log' };
  assert.deepEqual(findings, [
    { sha: 'c_new', ...unknown },
    { sha: 'c_old', ...unknown },
  ]);
  assert.deepEqual(counts, { attributed: 0, offline: 0, unknown: 2, unattributed: 0 });
});

test('the start of the log has no slack', () => {
  const alone = (authoredAt: Timestamp) => [commit('c_new', authoredAt)];
  assert.equal(verdict(log(), alone(at(0, -1))), 'unknown before-log');
  assert.equal(verdict(log(), alone(at(0))), 'unattributed');
  assert.equal(partialOf(log(), [NEW, commit('c_old', at(0, -1))]), true);
  assert.equal(partialOf(log(), [NEW, commit('c_old', at(0))]), false);
});

test('an explanation wins over a change authored before the log', () => {
  const commits = [commit('c_new', at(-10), { committedAt: at(10) })];
  assert.equal(verdict(log(decided(at(5), { id: 'e_write' })), commits), 'attributed e_write');
  const synced = outcome(at(30), at(5), { id: 'e_offline' });
  assert.equal(verdict(log(synced), commits), 'offline e_offline');
});

// Leases of an unattributed change, whose window is hour 10 to hour 20

test('an unattributed change lists every lease held in its window', () => {
  assert.deepEqual(leasesOf(), []);
  const events = [
    leased('lease.granted', at(2), { lease: 'l_1', fence: 1, globs: ['src/**'] }),
    leased('lease.granted', at(3), { lease: 'l_2', fence: 2, globs: ['docs/**'] }),
    leased('lease.granted', at(12), { lease: 'l_3', fence: 3, who: 'm_bea', globs: ['x', PATH] }),
    leased('lease.released', at(13), { lease: 'l_3', fence: 3, who: 'm_bea', globs: ['x', PATH] }),
    leased('lease.granted', at(14), { lease: 'l_4', fence: 4, who: 'm_cal', globs: ['SRC/*.ts'] }),
    leased('lease.granted', at(25), { lease: 'l_5', fence: 5 }),
  ];
  const expected = [held('m_ana', 1, 'l_1'), held('m_bea', 3, 'l_3'), held('m_cal', 4, 'l_4')];
  assert.deepEqual(leasesOf(...events), expected);
});

test('the slack of the window counts for leases too', () => {
  assert.deepEqual(leasesOf(leased('lease.granted', at(20, 4 * MINUTE))), [held('m_ana')]);
  assert.deepEqual(leasesOf(leased('lease.granted', at(20, 6 * MINUTE))), []);
  const until = (ts: Timestamp) =>
    leasesOf(leased('lease.granted', at(2)), leased('lease.released', ts));
  assert.deepEqual(until(at(10, -4 * MINUTE)), [held('m_ana')]);
  assert.deepEqual(until(at(10, -6 * MINUTE)), []);
});

test('a lease that ended before the window is not listed', () => {
  const granted = leased('lease.granted', at(2));
  assert.deepEqual(leasesOf(granted, leased('lease.released', at(8))), []);
  assert.deepEqual(leasesOf(granted, broken(at(8))), []);
});

test('an expired lease ends at its expiry, not when that was recorded', () => {
  const until = (expiresAt: Timestamp, ts: Timestamp) =>
    leasesOf(
      leased('lease.granted', at(2), { expiresAt }),
      leased('lease.expired', ts, { expiresAt }),
    );
  assert.deepEqual(until(at(8), at(12)), []);
  assert.deepEqual(until(at(12), at(25)), [held('m_ana')]);
});

test('a renewed lease is listed once', () => {
  const events = [2, 12, 14].map((hour, i) =>
    leased(i === 0 ? 'lease.granted' : 'lease.renewed', at(hour), { fence: 3 }),
  );
  assert.deepEqual(leasesOf(...events), [held('m_ana', 3)]);
});

test('a lease taken over or kept for someone has the new holder and fence', () => {
  const granted = leased('lease.granted', at(2));
  const taken = takenOver(at(5), 'm_ana', { who: 'm_bea', fence: 2 });
  assert.deepEqual(leasesOf(granted, taken), [held('m_bea', 2)]);
  assert.deepEqual(leasesOf(granted, pending(at(5), 'm_cal')), [held('m_cal')]);
});

test('a lease has an entry for each fence and holder it had in the window', () => {
  const granted = leased('lease.granted', at(2));
  const taken = takenOver(at(12), 'm_ana', { who: 'm_bea', fence: 2 });
  assert.deepEqual(leasesOf(granted, taken), [held('m_ana', 1), held('m_bea', 2)]);
  assert.deepEqual(leasesOf(granted, pending(at(12), 'm_cal')), [held('m_ana'), held('m_cal')]);
  assert.deepEqual(leasesOf(granted, pending(at(12), 'm_ana')), [held('m_ana')]);
});

test('leases are listed in the order of the log', () => {
  const events = [
    leased('lease.granted', at(2), { lease: 'l_2', fence: 1 }),
    leased('lease.granted', at(3), { lease: 'l_1', fence: 2, who: 'm_cal' }),
    takenOver(at(14), 'm_ana', { lease: 'l_2', fence: 3, who: 'm_bea' }),
  ];
  assert.deepEqual(leasesOf(...events), [
    held('m_ana', 1, 'l_2'),
    held('m_cal', 2, 'l_1'),
    held('m_bea', 3, 'l_2'),
  ]);
});

test('the end of a lease does not change its holder', () => {
  const expiresAt = at(12);
  const granted = leased('lease.granted', at(2), { who: 'm_bea', expiresAt });
  const cal = { who: 'm_cal', expiresAt };
  const ends = [
    leased('lease.released', at(12), cal),
    broken(at(12), cal),
    leased('lease.expired', at(13), cal),
  ];
  for (const end of ends) assert.deepEqual(leasesOf(granted, end), [held('m_bea')], end.kind);
  const kept = pending(at(3), 'm_ana', { who: 'm_bea' });
  assert.deepEqual(leasesOf(granted, kept, broken(at(12), cal)), [held('m_ana')]);
});

test('a lease first named when it is released or broken has an unknown holder', () => {
  const unknown = [{ leaseId: 'l_1', fence: 4, holder: 'unknown' }];
  assert.deepEqual(leasesOf(leased('lease.released', at(12), { fence: 4 })), unknown);
  assert.deepEqual(leasesOf(broken(at(12), { fence: 4 })), unknown);
  // Nobody knows how long it was held before that.
  assert.deepEqual(leasesOf(leased('lease.released', at(20, SLACK + 1))), []);
  assert.deepEqual(leasesOf(broken(at(20, SLACK + 1))), []);
});

test('a lease past its time is held until the log says it ended', () => {
  const granted = leased('lease.granted', at(2), { who: 'm_bea', expiresAt: at(8) });
  assert.deepEqual(leasesOf(granted), [held('m_bea')]);
  assert.deepEqual(othersLeasesOf(granted), [held('m_bea')]);
});

test('a lease is held at the very start and end of its time', () => {
  const granted = (ts: Timestamp) => leased('lease.granted', ts, { who: 'm_bea' });
  const released = (ts: Timestamp) => leased('lease.released', ts, { who: 'm_bea' });
  const bea = [held('m_bea')];
  assert.deepEqual(leasesOf(granted(at(20, SLACK))), bea);
  assert.deepEqual(leasesOf(granted(at(20, SLACK + 1))), []);
  assert.deepEqual(leasesOf(granted(at(2)), released(at(10, -SLACK))), bea);
  assert.deepEqual(leasesOf(granted(at(2)), released(at(10, -SLACK - 1))), []);
  // An offline change is compared at its own time, without slack.
  assert.deepEqual(othersLeasesOf(granted(at(15))), bea);
  assert.deepEqual(othersLeasesOf(granted(at(15, 1))), []);
  assert.deepEqual(othersLeasesOf(granted(at(2)), released(at(15))), bea);
  assert.deepEqual(othersLeasesOf(granted(at(2)), released(at(15, -1))), []);
});

test('a lease whose grant is no longer in the log is still listed', () => {
  assert.deepEqual(leasesOf(leased('lease.renewed', at(12), { fence: 9 })), [held('m_ana', 9)]);
  assert.deepEqual(leasesOf(pending(at(12), 'm_bea', { fence: 9 })), [held('m_bea', 9)]);
});

// Leases of an offline change, which Ana made at hour 15

test('an offline change lists the leases others held at that moment', () => {
  const bea = { who: 'm_bea' };
  const granted = leased('lease.granted', at(12), bea);
  const expiry = (expiresAt: Timestamp) => [
    leased('lease.granted', at(12), { ...bea, expiresAt }),
    leased('lease.expired', at(17), { ...bea, expiresAt }),
  ];
  const cases: [string, RoomEvent[], AuditLease[]][] = [
    ['granted before', [granted], [held('m_bea')]],
    ['granted after', [leased('lease.granted', at(16), bea)], []],
    ['on another path', [leased('lease.granted', at(12), { ...bea, globs: ['docs/**'] })], []],
    ['released before', [granted, leased('lease.released', at(14), bea)], []],
    ['released after', [granted, leased('lease.released', at(16), bea)], [held('m_bea')]],
    ['broken before', [granted, broken(at(14), { who: 'm_cal' })], []],
    ['broken after', [granted, broken(at(16), { who: 'm_cal' })], [held('m_bea')]],
    ['expired before, recorded after', expiry(at(14)), []],
    ['expired after', expiry(at(16)), [held('m_bea')]],
    ['first seen before', [leased('lease.renewed', at(14), bea)], [held('m_bea')]],
    ['first seen after', [leased('lease.renewed', at(16), bea)], []],
  ];
  for (const [name, events, expected] of cases) {
    assert.deepEqual(othersLeasesOf(...events), expected, name);
  }
});

test('an offline change does not list leases of the same member', () => {
  const events = [
    leased('lease.granted', at(11), { lease: 'l_1', fence: 1 }),
    leased('lease.granted', at(12), { lease: 'l_2', fence: 2, who: 'm_bea' }),
  ];
  assert.deepEqual(othersLeasesOf(...events), [held('m_bea', 2, 'l_2')]);
});

test('an offline change sees the holder and fence of that moment', () => {
  const by = (who: string) => leased('lease.granted', at(12), { who });
  const taken = (hour: number, from: string, who: string) =>
    takenOver(at(hour), from, { who, fence: 2 });
  const cases: [string, RoomEvent[], AuditLease[]][] = [
    ['taken from Ana before', [by('m_ana'), taken(14, 'm_ana', 'm_bea')], [held('m_bea', 2)]],
    ['taken from Ana after', [by('m_ana'), taken(16, 'm_ana', 'm_bea')], []],
    ['taken by Ana before', [by('m_bea'), taken(14, 'm_bea', 'm_ana')], []],
    ['taken by Ana after', [by('m_bea'), taken(16, 'm_bea', 'm_ana')], [held('m_bea', 1)]],
    ['kept for Bea', [by('m_ana'), pending(at(14), 'm_bea')], [held('m_bea')]],
    ['kept for Bea later', [by('m_ana'), pending(at(16), 'm_bea')], []],
    ['kept for Ana', [by('m_bea'), pending(at(14), 'm_ana', { who: 'm_bea' })], []],
  ];
  for (const [name, events, expected] of cases) {
    assert.deepEqual(othersLeasesOf(...events), expected, name);
  }
});

// Details settled later

test('a lease first named when it expires has an unknown holder, and was held until then', () => {
  const expired = (expiresAt: Timestamp) =>
    leased('lease.expired', at(14), { who: 'm_bea', fence: 4, expiresAt });
  assert.deepEqual(leasesOf(expired(at(12))), [{ leaseId: 'l_1', fence: 4, holder: 'unknown' }]);
  assert.deepEqual(leasesOf(expired(at(8))), []);
});

test('an unknown holder counts as another member', () => {
  const unknown = [{ leaseId: 'l_1', fence: 1, holder: 'unknown' }];
  assert.deepEqual(othersLeasesOf(leased('lease.released', at(15))), unknown);
  assert.deepEqual(othersLeasesOf(broken(at(15))), unknown);
});

test('both holders count at the moment of a takeover', () => {
  const taken = (ts: Timestamp) => [
    leased('lease.granted', at(2), { who: 'm_bea' }),
    takenOver(ts, 'm_bea', { who: 'm_cal', fence: 2 }),
  ];
  const [bea, cal] = [held('m_bea', 1), held('m_cal', 2)];
  assert.deepEqual(othersLeasesOf(...taken(at(15))), [bea, cal]);
  assert.deepEqual(othersLeasesOf(...taken(at(15, -1))), [cal]);
  assert.deepEqual(othersLeasesOf(...taken(at(15, 1))), [bea]);
  assert.deepEqual(leasesOf(...taken(at(10, -SLACK))), [bea, cal]);
  assert.deepEqual(leasesOf(...taken(at(20, SLACK))), [bea, cal]);
});

test('two spellings of a path in one commit are two findings', () => {
  const paths = ['src/A.ts', 'src/a.ts', 'src/A.ts'];
  const commits = [commit('c_new', at(20), { paths, parents: ['c_old'] }), OLD];
  const { findings } = report(commits, log(decided(at(12), { id: 'e_write' })));
  assert.deepEqual(
    findings.slice(0, -1).map((one) => [one.path, one.status]),
    [
      ['src/A.ts', 'attributed'],
      ['src/a.ts', 'attributed'],
    ],
  );
  assert.equal(verdict(log(decided(at(5))), commits, 'c_old'), 'attributed e_other');
});

test('a lease in the same folder that does not cover the path is not listed', () => {
  const globs = ['src/*.md', 'src/b/**', 'src/a', 'src/**/c.ts'];
  assert.deepEqual(leasesOf(leased('lease.granted', at(12), { globs })), []);
});

test('a path with more parts than an event can name is unknown', () => {
  const deep = (parts: number) => Array(parts).fill('d').join('/');
  const events = log(decided(at(12), { id: 'e_write', paths: ['d'] }));
  const seen = (parts: number) =>
    verdict(events, [commit('c_new', at(20), { paths: [deep(parts)] })]);
  assert.equal(seen(64), 'attributed e_write');
  assert.equal(seen(65), 'unknown path-too-deep');
  assert.equal(seen(100_000), 'unknown path-too-deep');
});

// Refusals

const damaged = (event: RoomEvent, data: object) => ({
  ...event,
  data: { ...event.data, ...data },
});

test('what can not be read is refused, and nothing throws', () => {
  const thrower = new Proxy({}, { get: () => assert.fail('a getter that throws') });
  const refused = (sha: string | null) => ({
    ...{ ok: false, code: 'invalidCommit', sha, reason: 'unreadable' },
  });
  const wrongCommits: [unknown, string | null][] = [
    ...[null, undefined, 7, 'c_new', {}].map((list): [unknown, null] => [list, null]),
    ...[null, undefined, 7, thrower].map((one): [unknown, null] => [[OLD, one], null]),
    [[{ ...NEW, sha: 7 }], null],
    ...[null, undefined, 'c_old', [7]].map((parents): [unknown, string] => [
      [{ ...NEW, parents }],
      'c_new',
    ]),
    ...[null, undefined, PATH, [7], [null]].map((paths): [unknown, string] => [
      [{ ...NEW, paths }],
      'c_new',
    ]),
  ];
  for (const [index, [list, sha]] of wrongCommits.entries()) {
    assert.deepEqual(audit(list as AuditCommit[], log()), refused(sha), `commits ${index}`);
  }
  const { data: _, ...bare } = decided(at(12));
  const wrongEvents: unknown[] = [
    ...[null, undefined, 7, 'e_1', {}],
    ...[[null], [undefined], [thrower], [bare]],
    // Skipping one of these would make a change look unexplained.
    [{ ...decided(at(12)), data: {} }],
    [{ ...outcome(at(12), at(12)), data: {} }],
    [{ ...leased('lease.granted', at(12)), data: {} }],
    [decided('soon')],
    [outcome(at(12), 'soon')],
    [leased('lease.expired', at(12), { expiresAt: 'soon' })],
    [decided(at(12), { paths: [7] as never })],
    [leased('lease.granted', at(12), { globs: null as never })],
    [leased('lease.granted', at(12), { fence: '1' as never })],
    [pending(at(12), undefined as never)],
    ...[undefined, 'WRITE', 7].map((action) => [damaged(decided(at(12)), { action })]),
    ...[undefined, 'ask', true].map((decision) => [damaged(decided(at(12)), { decision })]),
    ...[undefined, 'true', 1].map((offline) => [damaged(outcome(at(12), at(12)), { offline })]),
    ...['event_id', 'actor_id', 'on_behalf_of'].map((field) => [
      { ...decided(at(12)), [field]: undefined },
    ]),
  ];
  for (const [index, events] of wrongEvents.entries()) {
    assert.deepEqual(
      audit(HISTORY, events as RoomEvent[]),
      { ok: false, code: 'invalidEvents' },
      `events ${index}`,
    );
  }
});

test('a commit with a bad time is refused', () => {
  const refusal = { ok: false, code: 'invalidCommit', sha: 'c_bad', reason: 'bad-time' };
  const times = [
    '',
    'yesterday',
    '2027-02-30T00:00:00.000Z',
    '2027-03-04T13:00:00Z',
    '2027-03-04T13:00:00.000+01:00',
  ];
  for (const time of times) {
    for (const field of ['authoredAt', 'committedAt'] as const) {
      const bad = commit('c_bad', at(5), { [field]: time });
      assert.deepEqual(audit([OLD, bad], log()), refusal, `${field} ${time}`);
      assert.deepEqual(audit([{ ...bad, paths: [] }], []), refusal, `${field} ${time}, no paths`);
    }
  }
});

test('a hash given twice is refused', () => {
  const refusal = { ok: false, code: 'invalidCommit', sha: 'c_new', reason: 'duplicate' };
  assert.deepEqual(audit([NEW, NEW], log()), refusal);
  assert.deepEqual(audit([NEW, commit('c_new', 'soon')], log()), refusal);
  assert.deepEqual(audit([NEW, OLD, commit('c_new', at(30), { paths: [] })], log()), refusal);
});

test('the first commit that cannot be read is the one named', () => {
  const [bad, worse] = [commit('c_bad', 'soon'), commit('c_worse', 'later')];
  const refusal = { ok: false, code: 'invalidCommit' };
  assert.deepEqual(audit([OLD, bad, worse, OLD], log()), {
    ...refusal,
    sha: 'c_bad',
    reason: 'bad-time',
  });
  assert.deepEqual(audit([OLD, OLD, bad], log()), {
    ...refusal,
    sha: 'c_old',
    reason: 'duplicate',
  });
});

// Speed

test('5,000 commits and 100,000 events take less than five seconds', () => {
  const size = 5_000;
  const commits: AuditCommit[] = [];
  const events: RoomEvent[] = [];
  // Commit i is made at hour i + 1. The 20 events before it are half an hour older or less.
  for (let i = 0; i < size; i++) {
    const paths = [`src/f${i % 100}.ts`, `lib/g${i % 70}.ts`, `new/u${i}.ts`];
    commits.push(commit(`c_${i}`, at(i + 1), { parents: i === 0 ? [] : [`c_${i - 1}`], paths }));
    const ts = (minute: number) => at(i, (30 + minute) * MINUTE);
    const lease = { lease: `l_${Math.floor(i / 10)}`, fence: i + 2, globs: ['docs/**'] };
    events.push(decided(ts(0), { id: `e_${i}`, paths: [`src/f${i % 100}.ts`] }));
    events.push(command(ts(1)));
    events.push(
      leased(i === 0 ? 'lease.granted' : 'lease.renewed', ts(2), {
        lease: 'l_lib',
        globs: ['lib/**'],
      }),
    );
    if (i % 10 === 0) events.push(leased('lease.granted', ts(3), lease));
    else if (i % 10 === 9) events.push(leased('lease.released', ts(3), lease));
    else events.push(leased('lease.renewed', ts(3), lease));
    for (let j = 4; j < 20; j++) events.push(decided(ts(j), { paths: [`docs/d${j}.md`] }));
  }
  assert.equal(events.length, 100_000);

  const started = performance.now();
  const { findings, counts } = report(commits.toReversed(), events);
  const taken = performance.now() - started;

  assert.deepEqual(counts, { attributed: size, offline: 0, unknown: 0, unattributed: 2 * size });
  assert.equal(findings.length, 3 * size);
  const unattributed = { status: 'unattributed', leases: [] };
  assert.deepEqual(findings.slice(0, 3), [
    { sha: 'c_4999', path: 'src/f99.ts', status: 'attributed', source: source('e_4999') },
    {
      ...unattributed,
      sha: 'c_4999',
      path: 'lib/g29.ts',
      leases: [held('m_ana', 1, 'l_lib')],
      commands: 70,
      partial: false,
    },
    { ...unattributed, sha: 'c_4999', path: 'new/u4999.ts', commands: 5_000, partial: true },
  ]);
  assert.ok(taken < 5_000, `${taken} ms`);
});
