import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  acceptLeases,
  breakLease,
  type Claimant,
  checkWrite,
  claimLease,
  claimTask,
  endSessionLeases,
  handOffLeases,
  type LeaseChange,
  type LeaseTable,
  releaseLease,
  settleApproval,
} from '../src/arbiter.ts';
import { globKey, globMatches, globsOverlap } from '../src/glob.ts';
import {
  type AgentPrincipal,
  type Approval,
  type ApprovalState,
  describeFailure,
  type ErrorCode,
  type ErrorParams,
  type Failure,
  type Id,
  type Lease,
  type LeaseProof,
  type Result,
  type Timestamp,
} from '../src/index.ts';

// Helpers. Everything passed in is deeply frozen, so a function that changes an argument throws.

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) freeze(inner);
  }
  return value;
}

/** Minutes after the tests' "now", and milliseconds on top. */
const at = (minutes: number, ms = 0): Timestamp =>
  new Date(Date.parse('2027-03-04T13:00:00.000Z') + minutes * 60_000 + ms).toISOString();
const NOW = at(0);

const NAMES: ReadonlyMap<Id, string> = new Map([
  ['m_sam', 'sam'],
  ['m_ana', 'ana'],
  ['m_kim', 'kim'],
]);

const SAM: Claimant = freeze({ principal: 'agent:claude-code:s_1', memberId: 'm_sam' });
const SAM_CODEX: Claimant = freeze({ principal: 'agent:codex:s_2', memberId: 'm_sam' });
const SAM_PERSON: Claimant = freeze({ principal: 'human:m_sam', memberId: 'm_sam' });
const ANA: Claimant = freeze({ principal: 'agent:codex:s_3', memberId: 'm_ana' });
const ANA_PERSON: Claimant = freeze({ principal: 'human:m_ana', memberId: 'm_ana' });

const SAM_SESSION: AgentPrincipal = 'agent:claude-code:s_1';
const NEW = 'l_new';

/** A live lease of sam's session, unless told otherwise. */
const live = (id: Id, fence: number, globs: string[], over: Partial<Lease> = {}): Lease => ({
  id,
  globs,
  state: 'live',
  holder: SAM.principal,
  memberId: 'm_sam',
  reservedFor: null,
  fence,
  taskId: null,
  grantedAt: at(-30),
  expiresAt: at(20),
  ...over,
});
const anas: Partial<Lease> = { holder: ANA.principal, memberId: 'm_ana' };

/** A lease kept for sam after his session ended, unless told otherwise. */
const pending = (id: Id, fence: number, globs: string[], over: Partial<Lease> = {}): Lease =>
  live(id, fence, globs, { state: 'pending', reservedFor: 'm_sam', ...over });
const claimedBySam: Partial<Lease> = { holder: 'human:m_sam' };
const claimedByAna: Partial<Lease> = {
  holder: 'human:m_ana',
  memberId: 'm_ana',
  reservedFor: 'm_ana',
};

const LAST = 50;
const table = (leases: Lease[], over: Partial<LeaseTable> = {}): LeaseTable =>
  freeze({ leases, lastFence: LAST, names: NAMES, now: NOW, ...over });

const claim = (globs: string[], over: { minutes?: number; taskId?: Id; leaseId?: Id } = {}) =>
  freeze({ leaseId: NEW, globs, ...over });

const proof = (leaseId: Id, fence: number): LeaseProof => ({ leaseId, fence });

function value<T>(result: Result<T, Failure>): T {
  if (!result.ok) assert.fail(`refused: ${JSON.stringify(result)}`);
  return result.value;
}

function fails<C extends ErrorCode>(
  result: Result<unknown, Failure>,
  code: C,
  params: ErrorParams[C],
  label?: string,
): void {
  assert.deepEqual(result, { ok: false, code, params }, label);
  if (result.ok) return;
  const { message, next } = describeFailure(result);
  assert.ok(message.trim().length > 0 && next.trim().length > 0, label);
}

/** The table after the store has written a change. */
function apply(before: LeaseTable, change: LeaseChange): LeaseTable {
  const gone = new Set([...change.ended, ...change.changed.map((lease) => lease.id)]);
  return table([...before.leases.filter((lease) => !gone.has(lease.id)), ...change.changed], {
    lastFence: change.lastFence,
    now: before.now,
  });
}

const NOTHING: LeaseChange = { changed: [], ended: [], lastFence: LAST };

// Exports.

test('the package exports the arbiter and the glob functions', async () => {
  const core: Record<string, unknown> = await import('../src/index.ts');
  for (const name of [
    'normaliseGlob',
    'globKey',
    'globMatches',
    'globsOverlap',
    'isAbove',
    'claimLease',
    'releaseLease',
    'breakLease',
    'endSessionLeases',
    'handOffLeases',
    'acceptLeases',
    'checkWrite',
    'claimTask',
    'settleApproval',
  ]) {
    assert.equal(typeof core[name], 'function', name);
  }
});

// Claiming: a new lease.

test('an agent gets a new live lease for 60 minutes', () => {
  const lease: Lease = {
    id: NEW,
    globs: ['src/api/**', 'docs/*.md'],
    state: 'live',
    holder: SAM.principal,
    memberId: 'm_sam',
    reservedFor: null,
    fence: LAST + 1,
    taskId: null,
    grantedAt: NOW,
    expiresAt: at(60),
  };
  assert.deepEqual(claimLease(table([]), SAM, claim(['src/api/**', 'docs/*.md'])), {
    ok: true,
    value: { changed: [lease], ended: [], lastFence: LAST + 1, lease, outcome: 'granted' },
  });
});

test('a person gets a new pending lease, kept for them for 30 minutes', () => {
  const lease: Lease = {
    id: NEW,
    globs: ['src/api/**'],
    state: 'pending',
    holder: 'human:m_sam',
    memberId: 'm_sam',
    reservedFor: 'm_sam',
    fence: LAST + 1,
    taskId: null,
    grantedAt: NOW,
    expiresAt: at(30),
  };
  assert.deepEqual(claimLease(table([]), SAM_PERSON, claim(['src/api/**'])), {
    ok: true,
    value: { changed: [lease], ended: [], lastFence: LAST + 1, lease, outcome: 'granted' },
  });
});

test('a claim takes the minutes and the task it is given', () => {
  for (const claimant of [SAM, SAM_PERSON]) {
    const { lease } = value(
      claimLease(table([]), claimant, claim(['a'], { minutes: 480, taskId: 't_9' })),
    );
    assert.equal(lease.expiresAt, at(480));
    assert.equal(lease.taskId, 't_9');
  }
});

test('the first fence in a room is one above the last fence', () => {
  const { lease, lastFence } = value(
    claimLease(table([], { lastFence: 0 }), SAM, claim(['src/**'])),
  );
  assert.equal(lease.fence, 1);
  assert.equal(lastFence, 1);
});

test('claimed globs are normalised, and repeats dropped, in their first spelling and order', () => {
  const globs = ['src/**/**/B', 'docs/*', 'SRC/**/b', 'caf\u00e9', 'DOCS/*', 'cafe\u0301', 'a'];
  const { lease } = value(claimLease(table([]), SAM, claim(globs)));
  assert.deepEqual(lease.globs, ['src/**/B', 'docs/*', 'caf\u00e9', 'a']);
});

// Claiming: conflicts.

test('a lease that is not yours to use conflicts', () => {
  const rows: [name: string, lease: Lease, claimant: Claimant, ErrorParams['leaseConflict']][] = [
    [
      "another member's session",
      live('l_1', 3, ['src/api/**'], anas),
      SAM,
      { globs: ['src/api/**'], holderName: 'ana', holderClient: 'codex', expiresAt: at(20) },
    ],
    [
      "another member's session, for a person",
      live('l_1', 3, ['src/api/**'], anas),
      SAM_PERSON,
      { globs: ['src/api/**'], holderName: 'ana', holderClient: 'codex', expiresAt: at(20) },
    ],
    [
      'another session of the same member',
      live('l_1', 3, ['src/api/**']),
      SAM_CODEX,
      { globs: ['src/api/**'], holderName: 'sam', holderClient: 'claude-code', expiresAt: at(20) },
    ],
    [
      'a session of the person who claims',
      live('l_1', 3, ['src/api/**']),
      SAM_PERSON,
      { globs: ['src/api/**'], holderName: 'sam', holderClient: 'claude-code', expiresAt: at(20) },
    ],
    [
      'pending for another member who claimed it',
      pending('l_1', 3, ['src/api/**'], claimedByAna),
      SAM,
      { globs: ['src/api/**'], holderName: 'ana', holderClient: null, expiresAt: at(20) },
    ],
    [
      "pending for another member after this session's own handoff",
      pending('l_1', 3, ['src/api/**'], { reservedFor: 'm_ana' }),
      SAM,
      { globs: ['src/api/**'], holderName: 'ana', holderClient: null, expiresAt: at(20) },
    ],
    [
      'pending for another member, for a person',
      pending('l_1', 3, ['src/api/**'], claimedByAna),
      SAM_PERSON,
      { globs: ['src/api/**'], holderName: 'ana', holderClient: null, expiresAt: at(20) },
    ],
    [
      'a member whose name is missing',
      live('l_1', 3, ['src/api/**'], { ...anas, memberId: 'm_gone' }),
      SAM,
      { globs: ['src/api/**'], holderName: 'unknown', holderClient: 'codex', expiresAt: at(20) },
    ],
  ];
  for (const [name, lease, claimant, params] of rows) {
    for (const glob of ['src/api/**', 'SRC/API/a.ts', 'src/**', '**/a.ts', 'src/api']) {
      const result = claimLease(table([lease]), claimant, claim(['docs/**', glob]));
      fails(result, 'leaseConflict', params, `${name}, ${glob}`);
    }
    value(claimLease(table([lease]), claimant, claim(['docs/**', 'src/web/**'])));
  }
});

test("a conflict lists the holder's overlapping globs, in the holder's order and spelling", () => {
  const lease = live('l_1', 3, ['web/**', 'SRC/b.ts', 'docs/*', 'src/a.ts'], anas);
  fails(claimLease(table([lease]), SAM, claim(['src/**', 'web/x'])), 'leaseConflict', {
    globs: ['web/**', 'SRC/b.ts', 'src/a.ts'],
    holderName: 'ana',
    holderClient: 'codex',
    expiresAt: at(20),
  });
});

test('of several conflicts, the lowest fence is reported', () => {
  const leases = [
    live('l_a', 9, ['src/a.ts'], anas),
    pending('l_z', 4, ['src/b.ts'], { ...claimedByAna, expiresAt: at(7) }),
    live('l_b', 6, ['src/c.ts'], anas),
    live('l_c', 2, ['docs/**'], anas),
  ];
  for (const order of [leases, leases.toReversed()]) {
    fails(claimLease(table(order), SAM, claim(['src/a.ts', 'src/**'])), 'leaseConflict', {
      globs: ['src/b.ts'],
      holderName: 'ana',
      holderClient: null,
      expiresAt: at(7),
    });
  }
});

/** Ana's claim on the whole of `src`, pending with this fence. */
const anasPending = (fence: number) => pending('l_ana', fence, ['src/**'], claimedByAna);
const ANAS_PENDING: ErrorParams['leaseConflict'] = {
  globs: ['src/**'],
  holderName: 'ana',
  holderClient: null,
  expiresAt: at(20),
};

test('a pending lease of another member stops a renewal or takeover only if it is newer', () => {
  const rows: [name: string, lease: Lease, claimant: Claimant, outcome: string][] = [
    ['a renewal', live('l_1', 5, ['src/a.ts']), SAM, 'renewed'],
    ['a takeover', pending('l_1', 5, ['src/a.ts']), SAM, 'taken-over'],
    ['a renewal by a person', pending('l_1', 5, ['src/a.ts'], claimedBySam), SAM_PERSON, 'renewed'],
    ['a person extending a handoff', pending('l_1', 5, ['src/a.ts'], anas), SAM_PERSON, 'renewed'],
  ];
  for (const [name, lease, claimant, outcome] of rows) {
    const ask = (fence: number) =>
      claimLease(table([anasPending(fence), lease]), claimant, claim(['src/a.ts']));
    assert.equal(value(ask(4)).outcome, outcome, name);
    // Newer than the lease had before the change, although the takeover would get a higher fence.
    fails(ask(6), 'leaseConflict', ANAS_PENDING, name);
  }
});

test('a new lease conflicts with every pending lease of another member, older or newer', () => {
  for (const fence of [2, 6]) {
    const leases = [anasPending(fence), live('l_1', 5, ['src/a.ts', 'src/b.ts'])];
    // Taking one glob out of a lease you hold makes a new lease too.
    for (const globs of [['src/c.ts'], ['src/a.ts']]) {
      fails(claimLease(table(leases), SAM, claim(globs)), 'leaseConflict', ANAS_PENDING);
    }
  }
});

test("another holder's live lease stops a renewal and a takeover, older or newer", () => {
  for (const fence of [4, 6]) {
    const blocker = live('l_ana', fence, ['src/**'], anas);
    const params = { ...ANAS_PENDING, holderClient: 'codex' } as const;
    for (const [lease, claimant] of [
      [live('l_1', 5, ['src/a.ts']), SAM],
      [pending('l_1', 5, ['src/a.ts']), SAM],
      [pending('l_1', 5, ['src/a.ts']), SAM_PERSON],
    ] as const) {
      const result = claimLease(table([blocker, lease]), claimant, claim(['src/a.ts']));
      fails(result, 'leaseConflict', params);
    }
  }
});

// Claiming: renewing.

test('claiming exactly the globs you hold renews the lease', () => {
  const mine = live('l_1', 3, ['src/API/**', 'docs/*'], { taskId: 't_1' });
  const other = live('l_2', 4, ['web/**'], anas);
  const renewed: Lease = { ...mine, expiresAt: at(60) };
  for (const globs of [
    ['src/API/**', 'docs/*'],
    ['docs/*', 'src/api/**'],
    ['DOCS/*', 'src/api/**/**', 'docs/*'],
  ]) {
    assert.deepEqual(value(claimLease(table([other, mine]), SAM, claim(globs))), {
      changed: [renewed],
      ended: [],
      lastFence: LAST,
      lease: renewed,
      outcome: 'renewed',
    });
  }
});

test('a renewal keeps the later end time, and changes the task only if one is sent', () => {
  const rows: [expiresAt: Timestamp, minutes: number | undefined, expected: Timestamp][] = [
    [at(59, 59_999), undefined, at(60)],
    [at(60, 1), undefined, at(60, 1)],
    [at(200), 30, at(200)],
    [at(20), 30, at(30)],
  ];
  for (const [expiresAt, minutes, expected] of rows) {
    const mine = live('l_1', 3, ['a'], { taskId: 't_1', expiresAt });
    const minutesSent = minutes === undefined ? {} : { minutes };
    const same = value(claimLease(table([mine]), SAM, claim(['a'], minutesSent)));
    assert.deepEqual(same.lease, { ...mine, expiresAt: expected });
    const moved = value(
      claimLease(table([mine]), SAM, claim(['a'], { ...minutesSent, taskId: 't_2' })),
    );
    assert.deepEqual(moved.lease, { ...mine, expiresAt: expected, taskId: 't_2' });
    assert.equal(moved.outcome, 'renewed');
  }
});

test('a renewal that changes nothing still lists its lease', () => {
  const rows: [Claimant, Lease][] = [
    [SAM, live('l_1', 3, ['a'], { expiresAt: at(200) })],
    [SAM_PERSON, pending('l_1', 3, ['a'], { ...claimedBySam, expiresAt: at(200) })],
  ];
  for (const [claimant, mine] of rows) {
    assert.deepEqual(value(claimLease(table([mine]), claimant, claim(['a']))), {
      changed: [mine],
      ended: [],
      lastFence: LAST,
      lease: mine,
      outcome: 'renewed',
    });
  }
});

test('of several matching pending leases, a person renews the newest and the others stay', () => {
  const leases = [
    pending('l_z', 8, ['a'], claimedBySam),
    pending('l_a', 9, ['a'], anas),
    pending('l_b', 4, ['a'], { ...claimedBySam, expiresAt: at(200) }),
  ];
  for (const order of [leases, leases.toReversed()]) {
    const result = value(claimLease(table(order), SAM_PERSON, claim(['a'])));
    assert.equal(result.outcome, 'renewed');
    assert.deepEqual(result.lease, { ...leases[1], expiresAt: at(30) });
    assert.deepEqual(result.changed, [result.lease]);
    assert.deepEqual(result.ended, []);
  }
});

test('a person renews their own pending lease for 30 minutes and keeps the fence', () => {
  const mine = pending('l_1', 3, ['src/**'], { ...claimedBySam, taskId: 't_1' });
  const lease: Lease = { ...mine, expiresAt: at(30) };
  assert.deepEqual(value(claimLease(table([mine]), SAM_PERSON, claim(['SRC/**']))), {
    changed: [lease],
    ended: [],
    lastFence: LAST,
    lease,
    outcome: 'renewed',
  });
  const longer = pending('l_1', 3, ['src/**'], { ...claimedBySam, expiresAt: at(90) });
  const kept = value(claimLease(table([longer]), SAM_PERSON, claim(['src/**'])));
  assert.equal(kept.lease.expiresAt, at(90));
});

test('a person who claims what a handoff or an ended session left for them extends it', () => {
  const leases = [
    pending('l_1', 3, ['src/**'], { holder: ANA.principal, memberId: 'm_ana' }),
    pending('l_1', 3, ['src/**'], { holder: SAM_SESSION }),
  ];
  for (const left of leases) {
    const lease: Lease = { ...left, expiresAt: at(30) };
    assert.deepEqual(value(claimLease(table([left]), SAM_PERSON, claim(['src/**']))), {
      changed: [lease],
      ended: [],
      lastFence: LAST,
      lease,
      outcome: 'renewed',
    });
  }
});

// Claiming: taking over.

test('an agent takes over a pending lease with exactly the same globs, with a new fence', () => {
  const leases = [
    pending('l_1', 3, ['src/API/**', 'a'], { ...claimedBySam, taskId: 't_1' }),
    pending('l_1', 3, ['src/API/**', 'a'], { holder: SAM_CODEX.principal, taskId: 't_1' }),
    pending('l_1', 3, ['src/API/**', 'a'], { ...anas, taskId: 't_1' }),
  ];
  for (const left of leases) {
    const lease: Lease = {
      ...left,
      state: 'live',
      holder: SAM.principal,
      memberId: 'm_sam',
      reservedFor: null,
      fence: LAST + 1,
      grantedAt: NOW,
      expiresAt: at(60),
    };
    const result = claimLease(table([left]), SAM, claim(['A', 'src/api/**']));
    assert.deepEqual(value(result), {
      changed: [lease],
      ended: [],
      lastFence: LAST + 1,
      lease,
      outcome: 'taken-over',
    });
    const sent = value(
      claimLease(table([left]), SAM, claim(['a', 'src/api/**'], { minutes: 45, taskId: 't_2' })),
    );
    assert.deepEqual(sent.lease, { ...lease, expiresAt: at(45), taskId: 't_2' });
  }
});

test('a takeover keeps the later end time', () => {
  for (const [expiresAt, minutes, expected] of [
    [at(200), 30, at(200)],
    [at(30, 1), 30, at(30, 1)],
    [at(29, 59_999), 30, at(30)],
  ] as const) {
    const left = pending('l_1', 3, ['a'], { ...claimedBySam, expiresAt });
    const result = value(claimLease(table([left]), SAM, claim(['a'], { minutes })));
    assert.equal(result.outcome, 'taken-over');
    assert.equal(result.lease.expiresAt, expected);
  }
});

test('of several matching pending leases, the newest is taken over and the others end', () => {
  const leases = [
    pending('l_a', 9, ['src/**']),
    pending('l_z', 4, ['SRC/**'], claimedBySam),
    pending('l_b', 6, ['src/**']),
    pending('l_c', 5, ['src/**', 'docs/**']),
  ];
  for (const order of [leases, leases.toReversed()]) {
    const result = value(claimLease(table(order), SAM, claim(['src/**'])));
    assert.equal(result.outcome, 'taken-over');
    assert.equal(result.lease.id, 'l_a');
    assert.equal(result.lease.fence, LAST + 1);
    assert.deepEqual(result.changed, [result.lease]);
    assert.deepEqual(result.ended, ['l_z', 'l_b']);
    assert.equal(result.lastFence, LAST + 1);
  }
});

test('a takeover of several leases keeps the latest of their end times', () => {
  for (const [older, newer, expected] of [
    [at(200), at(20), at(200)],
    [at(20), at(200), at(200)],
    [at(20), at(25), at(60)],
  ] as const) {
    const leases = [
      pending('l_1', 3, ['a'], { expiresAt: older }),
      pending('l_2', 4, ['a'], { expiresAt: newer }),
    ];
    const { lease, ended } = value(claimLease(table(leases), SAM, claim(['a'])));
    assert.deepEqual([lease.id, lease.expiresAt, ended], ['l_2', expected, ['l_1']]);
  }
});

test('a pending lease of your own with other globs neither blocks you nor changes', () => {
  const kept = pending('l_1', 3, ['src/**', 'docs/**'], claimedBySam);
  for (const claimant of [SAM, SAM_PERSON]) {
    const result = value(claimLease(table([kept]), claimant, claim(['src/**'])));
    assert.equal(result.outcome, 'granted');
    assert.equal(result.lease.id, NEW);
    assert.deepEqual(result.changed, [result.lease]);
    assert.deepEqual(result.ended, []);
  }
});

test('your own live lease is renewed before a pending one is taken over', () => {
  const leases = [pending('l_1', 2, ['src/**']), live('l_2', 3, ['src/**'])];
  const result = value(claimLease(table(leases), SAM, claim(['src/**'])));
  assert.equal(result.outcome, 'renewed');
  assert.equal(result.lease.id, 'l_2');
  assert.deepEqual(result.ended, []);
});

// Claiming: moving globs.

test('claiming some of your globs moves them, and the old lease keeps the rest', () => {
  const mine = live('l_1', 3, ['a', 'SRC/**', 'b'], { taskId: 't_1' });
  const { lease, changed, ended, lastFence, outcome } = value(
    claimLease(table([mine]), SAM, claim(['src/**', 'c'])),
  );
  assert.equal(outcome, 'granted');
  assert.deepEqual(lease.globs, ['src/**', 'c']);
  assert.equal(lease.taskId, null);
  assert.deepEqual(changed, [{ ...mine, globs: ['a', 'b'] }, lease]);
  assert.deepEqual(ended, []);
  assert.equal(lastFence, LAST + 1);
});

test('an old lease ends when all its globs have moved', () => {
  const leases = [
    live('l_z', 3, ['a']),
    live('l_b', 5, ['b', 'x']),
    live('l_a', 4, ['c', 'B/c']),
    live('l_o', 6, ['z'], anas),
  ];
  for (const order of [leases, leases.toReversed()]) {
    const result = value(claimLease(table(order), SAM, claim(['a', 'b', 'c', 'b/c'])));
    assert.equal(result.outcome, 'granted');
    assert.deepEqual(result.ended, ['l_z', 'l_a']);
    assert.deepEqual(
      result.changed.map((lease) => [lease.id, lease.fence, lease.globs]),
      [
        ['l_b', 5, ['x']],
        [NEW, LAST + 1, ['a', 'b', 'c', 'b/c']],
      ],
    );
  }
});

test('globs that only overlap, without being equal, do not move', () => {
  const mine = live('l_1', 3, ['src/api/**']);
  const result = value(claimLease(table([mine]), SAM, claim(['src/**'])));
  assert.deepEqual(result.changed, [result.lease]);
  assert.deepEqual(result.ended, []);
});

test('a lease that globs move to ends no sooner than the lease they came from', () => {
  const rows: [old: Timestamp[], minutes: number, expected: Timestamp][] = [
    [[at(200)], 30, at(200)],
    [[at(20)], 30, at(30)],
    [[at(90), at(200)], 30, at(200)],
  ];
  for (const [old, minutes, expected] of rows) {
    const leases = old.map((expiresAt, i) =>
      live(`l_${i}`, i + 1, [`g${i}`, 'rest'], { expiresAt }),
    );
    const globs = [...leases.keys()].map((i) => `g${i}`);
    const { lease } = value(claimLease(table(leases), SAM, claim(globs, { minutes })));
    assert.equal(lease.expiresAt, expected);
  }
});

test('globs move to a lease that is taken over too, and changes follow the old fences', () => {
  for (const [keptFence, order] of [
    [3, ['l_kept', 'l_mine']],
    [8, ['l_mine', 'l_kept']],
  ] as const) {
    const leases = [
      live('l_mine', 5, ['a', 'x'], { expiresAt: at(100) }),
      live('l_gone', 6, ['b'], { expiresAt: at(80) }),
      pending('l_kept', keptFence, ['a', 'b']),
    ];
    const result = value(claimLease(table(leases), SAM, claim(['a', 'b'])));
    assert.equal(result.outcome, 'taken-over');
    assert.equal(result.lease.id, 'l_kept');
    assert.equal(result.lease.expiresAt, at(100));
    assert.deepEqual(result.ended, ['l_gone']);
    assert.deepEqual(
      result.changed.map((lease) => lease.id),
      order,
    );
    assert.deepEqual(result.changed.find((lease) => lease.id === 'l_mine')?.globs, ['x']);
  }
});

test('no glob moves between pending leases when a person claims', () => {
  const mine = pending('l_1', 3, ['a', 'b'], claimedBySam);
  const result = value(claimLease(table([mine]), SAM_PERSON, claim(['a'])));
  assert.deepEqual(result.changed, [result.lease]);
  assert.deepEqual(result.ended, []);
});

// The end of a lease.

test('a lease exists until, and not at, its end time', () => {
  const rows: [expiresAt: Timestamp, exists: boolean][] = [
    [at(0, -1), false],
    [at(0), false],
    [at(0, 1), true],
  ];
  for (const [expiresAt, exists] of rows) {
    const mine = table([live('l_1', 3, ['a'], { expiresAt })]);
    const kept = table([pending('l_1', 3, ['a'], { expiresAt })]);
    const missing = { what: 'item' } as const;

    for (const [other, holderClient] of [
      [mine, 'claude-code'],
      [kept, null],
    ] as const) {
      const claimed = claimLease(other, ANA, claim(['a']));
      if (exists) {
        fails(claimed, 'leaseConflict', {
          globs: ['a'],
          holderName: 'sam',
          holderClient,
          expiresAt,
        });
      } else {
        const granted = value(claimed);
        assert.deepEqual([granted.changed, granted.ended], [[granted.lease], []]);
      }
    }
    assert.equal(
      value(claimLease(mine, SAM, claim(['a']))).outcome,
      exists ? 'renewed' : 'granted',
    );
    assert.equal(
      value(claimLease(kept, SAM, claim(['a']))).outcome,
      exists ? 'taken-over' : 'granted',
    );

    const released = releaseLease(mine, 'm_sam', 'l_1');
    const broken = breakLease(mine, 'l_1');
    const handedOff = handOffLeases(mine, SAM, ['l_1'], 'm_ana');
    if (exists) {
      assert.deepEqual(value(released).ended, ['l_1']);
      assert.deepEqual(value(broken).ended, ['l_1']);
      assert.equal(value(handedOff).changed.length, 1);
    } else {
      fails(released, 'notFound', missing);
      fails(broken, 'notFound', missing);
      fails(handedOff, 'notFound', missing);
    }

    assert.deepEqual(
      value(endSessionLeases(mine, SAM_SESSION, 'release')).ended,
      exists ? ['l_1'] : [],
    );
    assert.equal(
      value(endSessionLeases(mine, SAM_SESSION, 'pending')).changed.length,
      exists ? 1 : 0,
    );
    assert.equal(value(acceptLeases(kept, SAM, ['l_1'])).changed.length, exists ? 1 : 0);

    const written = checkWrite(mine, SAM, ['a'], [proof('l_1', 3)]);
    if (exists) assert.deepEqual(value(written), [{ id: 'l_1', expiresAt }]);
    else fails(written, 'staleFence', { leaseId: 'l_1', presented: 3 });
    const others = checkWrite(mine, ANA, ['a'], []);
    if (exists) {
      fails(others, 'leaseConflict', {
        globs: ['a'],
        holderName: 'sam',
        holderClient: 'claude-code',
        expiresAt,
      });
    } else {
      fails(others, 'leaseRequired', { paths: ['a'] });
    }
  }
});

test('more paths do not make a write go through the leases and proofs again', () => {
  /** How often the leases of the table, and the ids in the proofs, are looked at. */
  const looks = (paths: string[], held: number) => {
    const leases = Array.from({ length: held }, (_, i) => live(`l_${i}`, i + 1, [`d${i}/**`]));
    let ofLeases = 0;
    let ofProofs = 0;
    const counted: LeaseTable = {
      ...table([]),
      get leases() {
        ofLeases += 1;
        return leases;
      },
    };
    const proofs = leases.map(({ id, fence }) => ({
      get leaseId() {
        ofProofs += 1;
        return id;
      },
      fence,
    }));
    assert.equal(value(checkWrite(counted, SAM, paths, proofs)).length, 1);
    return { ofLeases, ofProofs };
  };
  const many = Array.from({ length: 50 }, (_, i) => `d0/${i}`);
  assert.deepEqual(looks(many, 40), looks(['d0/a'], 40));
  // Each proof is looked up by its id, and not compared with every lease.
  assert.equal(looks(['d0/a'], 40).ofProofs, 10 * looks(['d0/a'], 4).ofProofs);
});

test('a current time that is not a valid timestamp is refused everywhere', () => {
  const leases = [live('l_1', 3, ['a']), pending('l_2', 4, ['b'])];
  for (const now of [
    '',
    'now',
    '2027-03-04',
    '2027-03-04T13:00:00Z',
    '2027-03-04T13:00:00.000',
    '2027-03-04T13:00:00.000+00:00',
    '2027-03-04 13:00:00.000Z',
    '2027-13-04T13:00:00.000Z',
    '2027-02-30T13:00:00.000Z',
    '2027-03-04T13:61:00.000Z',
    ' 2027-03-04T13:00:00.000Z',
  ]) {
    const broken = table(leases, { now });
    const results: Result<unknown, Failure>[] = [
      claimLease(broken, SAM, claim(['a'])),
      claimLease(broken, SAM_PERSON, claim(['z'])),
      releaseLease(broken, 'm_sam', 'l_1'),
      breakLease(broken, 'l_1'),
      endSessionLeases(broken, SAM_SESSION, 'release'),
      endSessionLeases(broken, SAM_SESSION, 'pending'),
      handOffLeases(broken, SAM, ['l_1'], 'm_ana'),
      acceptLeases(broken, SAM, ['l_2']),
      checkWrite(broken, SAM, ['a'], [proof('l_1', 3)]),
      settleApproval(APPROVAL, APPROVE, now),
    ];
    for (const result of results) {
      fails(result, 'invalidInput', { field: 'now', problem: 'bad-format' }, now);
    }
  }
});

// Giving back and breaking.

test('only the member a lease is reserved for can release it', () => {
  const handedOff = pending('l_1', 3, ['a'], { reservedFor: 'm_ana' });
  const rows: [name: string, lease: Lease, memberId: Id, allowed: boolean][] = [
    ['live, its member', live('l_1', 3, ['a']), 'm_sam', true],
    ['live, another member', live('l_1', 3, ['a']), 'm_ana', false],
    ['pending, its member', pending('l_1', 3, ['a']), 'm_sam', true],
    ['pending, another member', pending('l_1', 3, ['a']), 'm_ana', false],
    ['handed off, the recipient', handedOff, 'm_ana', true],
    ['handed off, the giver', handedOff, 'm_sam', false],
  ];
  const rest = live('l_2', 4, ['b']);
  for (const [name, lease, memberId, allowed] of rows) {
    const result = releaseLease(table([lease, rest]), memberId, 'l_1');
    if (allowed) assert.deepEqual(value(result), { ...NOTHING, ended: ['l_1'] }, name);
    else fails(result, 'notFound', { what: 'item' }, name);
  }
  fails(releaseLease(table([rest]), 'm_sam', 'l_none'), 'notFound', { what: 'item' });
  fails(releaseLease(table([]), 'm_sam', ''), 'notFound', { what: 'item' });
});

test('any lease that exists can be broken', () => {
  const leases = [live('l_1', 3, ['a']), pending('l_2', 4, ['b'], claimedByAna)];
  for (const id of ['l_1', 'l_2']) {
    assert.deepEqual(value(breakLease(table(leases), id)), { ...NOTHING, ended: [id] });
  }
  fails(breakLease(table(leases), 'l_none'), 'notFound', { what: 'item' });
  fails(breakLease(table([]), 'l_1'), 'notFound', { what: 'item' });
});

// The end of a session.

const SESSION_TABLE = [
  live('l_a', 9, ['a'], { taskId: 't_1', expiresAt: at(400) }),
  live('l_z', 4, ['b']),
  live('l_other', 5, ['c'], { holder: SAM_CODEX.principal }),
  pending('l_kept', 6, ['d']),
  live('l_ana', 7, ['e'], anas),
];

test('ending a session with `release` ends its live leases, and no others', () => {
  assert.deepEqual(value(endSessionLeases(table(SESSION_TABLE), SAM_SESSION, 'release')), {
    ...NOTHING,
    ended: ['l_z', 'l_a'],
  });
});

test('ending a session with `pending` keeps its live leases for its member for 30 minutes', () => {
  const change = value(endSessionLeases(table(SESSION_TABLE), SAM_SESSION, 'pending'));
  const kept = { state: 'pending', reservedFor: 'm_sam', expiresAt: at(30) } as const;
  assert.deepEqual(change, {
    ...NOTHING,
    changed: [
      { ...live('l_z', 4, ['b']), ...kept },
      { ...live('l_a', 9, ['a'], { taskId: 't_1' }), ...kept },
    ],
  });
});

test('ending a session without leases changes nothing', () => {
  for (const mode of ['release', 'pending'] as const) {
    // The same session id at another client is another session.
    for (const session of ['agent:codex:s_1', 'agent:claude-code:s_9'] as const) {
      assert.deepEqual(
        value(endSessionLeases(table(SESSION_TABLE), session, mode)),
        NOTHING,
        session,
      );
    }
  }
});

// Handing off.

test('a handoff keeps leases for the recipient for 30 minutes', () => {
  const leases = [
    live('l_a', 9, ['a'], { taskId: 't_1', expiresAt: at(400) }),
    pending('l_z', 4, ['b'], claimedBySam),
    live('l_rest', 5, ['c']),
  ];
  const change = value(handOffLeases(table(leases), SAM, ['l_a', 'l_z', 'l_a'], 'm_ana'));
  const kept = { state: 'pending', reservedFor: 'm_ana', expiresAt: at(30) } as const;
  assert.deepEqual(change, {
    ...NOTHING,
    changed: [
      { ...pending('l_z', 4, ['b'], claimedBySam), ...kept },
      { ...live('l_a', 9, ['a'], { taskId: 't_1' }), ...kept },
    ],
  });
  assert.deepEqual(value(handOffLeases(table(leases), SAM, [], 'm_ana')), NOTHING);
});

test("a handoff brings the session's overlapping live leases along, and theirs in turn", () => {
  const leases = [
    live('l_a', 9, ['a/**'], { expiresAt: at(400) }),
    live('l_b', 4, ['A/x', 'b/x']),
    live('l_c', 6, ['b/**', 'c']),
    live('l_apart', 5, ['d']),
    // These overlap too, but the session does not hold them.
    live('l_codex', 7, ['a/y'], { holder: SAM_CODEX.principal }),
    pending('l_kept', 3, ['b/y'], claimedBySam),
    live('l_expired', 2, ['c'], { expiresAt: NOW }),
  ];
  const kept = { state: 'pending', reservedFor: 'm_ana', expiresAt: at(30) } as const;
  for (const order of [leases, leases.toReversed()]) {
    for (const ids of [['l_a'], ['l_b'], ['l_c'], ['l_c', 'l_a']]) {
      assert.deepEqual(value(handOffLeases(table(order), SAM, ids, 'm_ana')), {
        ...NOTHING,
        changed: [
          { ...live('l_b', 4, ['A/x', 'b/x']), ...kept },
          { ...live('l_c', 6, ['b/**', 'c']), ...kept },
          { ...live('l_a', 9, ['a/**']), ...kept },
        ],
      });
    }
    const alone = value(handOffLeases(table(order), SAM, ['l_apart'], 'm_ana'));
    assert.deepEqual(
      alone.changed.map((lease) => lease.id),
      ['l_apart'],
    );
  }
});

test("a person's handoff of a pending lease brings no other pending lease along", () => {
  const leases = [
    pending('l_1', 3, ['a/**'], claimedBySam),
    pending('l_2', 4, ['a/x'], claimedBySam),
    pending('l_3', 5, ['a/y']),
  ];
  for (const id of ['l_1', 'l_2', 'l_3']) {
    const { changed } = value(handOffLeases(table(leases), SAM_PERSON, [id], 'm_ana'));
    assert.deepEqual(
      changed.map((lease) => lease.id),
      [id],
    );
  }
});

test("a person's handoff brings the overlapping live leases of their sessions along", () => {
  const leases = [
    live('l_wide', 3, ['src/**']),
    live('l_api', 4, ['src/api/**']),
    live('l_docs', 5, ['docs/**'], { holder: SAM_CODEX.principal }),
    pending('l_page', 6, ['docs/a.md'], claimedBySam),
    live('l_test', 7, ['test/**']),
    live('l_ana', 8, ['web/**'], anas),
  ];
  const rows: [listed: Id, moved: Id[]][] = [
    ['l_api', ['l_wide', 'l_api']],
    ['l_page', ['l_docs', 'l_page']],
    ['l_test', ['l_test']],
  ];
  for (const [listed, moved] of rows) {
    const before = table(leases);
    const change = value(handOffLeases(before, SAM_PERSON, [listed], 'm_ana'));
    assert.deepEqual(
      change.changed.map((lease) => lease.id),
      moved,
    );
    const accepted = value(acceptLeases(apply(before, change), ANA, moved));
    assert.equal(accepted.changed.length + accepted.ended.length, moved.length, listed);
  }
});

test('you can hand off only what is yours, and one bad id stops the whole handoff', () => {
  const mine = live('l_1', 3, ['a']);
  const rows: [name: string, lease: Lease, claimant: Claimant, allowed: boolean][] = [
    ['my own', live('l_2', 4, ['b']), SAM, true],
    ["my other session's", live('l_2', 4, ['b'], { holder: SAM_CODEX.principal }), SAM, false],
    ['pending for me', pending('l_2', 4, ['b'], { ...anas, reservedFor: 'm_sam' }), SAM, true],
    ['given away already', pending('l_2', 4, ['b'], { reservedFor: 'm_ana' }), SAM, false],
    ["another member's", live('l_2', 4, ['b'], anas), SAM, false],
    ["another member's, by a person", live('l_2', 4, ['b'], anas), SAM_PERSON, false],
    ["a person's own session's", live('l_2', 4, ['b']), SAM_PERSON, true],
  ];
  for (const [name, lease, claimant, allowed] of rows) {
    const result = handOffLeases(table([mine, lease]), claimant, ['l_1', 'l_2'], 'm_kim');
    if (allowed) {
      assert.deepEqual(
        value(result).changed.map((changed) => [changed.id, changed.reservedFor]),
        [
          ['l_1', 'm_kim'],
          ['l_2', 'm_kim'],
        ],
        name,
      );
    } else {
      fails(result, 'notFound', { what: 'item' }, name);
    }
  }
  fails(handOffLeases(table([mine]), SAM, ['l_1', 'l_none'], 'm_ana'), 'notFound', {
    what: 'item',
  });
});

test('you can hand off to yourself, for your other client', () => {
  const before = table([live('l_1', 3, ['a'])]);
  const after = apply(before, value(handOffLeases(before, SAM, ['l_1'], 'm_sam')));
  const { changed } = value(acceptLeases(after, SAM_CODEX, ['l_1']));
  assert.deepEqual(
    changed.map((lease) => [lease.holder, lease.state, lease.fence]),
    [[SAM_CODEX.principal, 'live', LAST + 1]],
  );
});

// Accepting.

test('an agent accepts pending leases in the order of their old fences', () => {
  const leases = [
    pending('l_a', 9, ['a'], { reservedFor: 'm_ana', taskId: 't_1' }),
    pending('l_z', 4, ['b'], { reservedFor: 'm_ana' }),
    pending('l_rest', 5, ['c'], { reservedFor: 'm_ana' }),
  ];
  const taken = {
    state: 'live',
    holder: ANA.principal,
    memberId: 'm_ana',
    reservedFor: null,
    grantedAt: NOW,
    expiresAt: at(60),
  } as const;
  for (const ids of [
    ['l_a', 'l_z'],
    ['l_z', 'l_a', 'l_z'],
  ]) {
    assert.deepEqual(value(acceptLeases(table(leases), ANA, ids)), {
      changed: [
        { ...pending('l_z', 4, ['b']), ...taken, fence: LAST + 1 },
        { ...pending('l_a', 9, ['a'], { taskId: 't_1' }), ...taken, fence: LAST + 2 },
      ],
      ended: [],
      lastFence: LAST + 2,
    });
  }
});

test('a person who accepts gets a new fence, and the lease waits for their session', () => {
  const left = pending('l_1', 3, ['a'], { reservedFor: 'm_ana', taskId: 't_1' });
  const change = value(acceptLeases(table([left]), ANA_PERSON, ['l_1']));
  assert.deepEqual(change.ended, []);
  assert.equal(change.lastFence, LAST + 1);
  assert.equal(change.changed.length, 1);
  assert.deepEqual(change.changed[0], {
    id: 'l_1',
    globs: ['a'],
    state: 'pending',
    holder: 'human:m_ana',
    memberId: 'm_ana',
    reservedFor: 'm_ana',
    fence: LAST + 1,
    taskId: 't_1',
    grantedAt: NOW,
    expiresAt: at(30),
  });
});

test('accepting keeps the later end time', () => {
  for (const [claimant, usual] of [
    [ANA, at(60)],
    [ANA_PERSON, at(30)],
  ] as const) {
    for (const [expiresAt, expected] of [
      [at(5), usual],
      [at(200), at(200)],
    ] as const) {
      const left = pending('l_1', 3, ['a'], { reservedFor: 'm_ana', expiresAt });
      const { changed } = value(acceptLeases(table([left]), claimant, ['l_1']));
      assert.deepEqual(
        changed.map((lease) => lease.expiresAt),
        [expected],
      );
    }
  }
});

test('a pending lease of another member stops an accept only if it is newer', () => {
  const left = pending('l_1', 5, ['src/a.ts'], { ...anas, reservedFor: 'm_sam' });
  for (const claimant of [SAM, SAM_PERSON]) {
    const accept = (fence: number) =>
      value(acceptLeases(table([anasPending(fence), left]), claimant, ['l_1', 'l_ana']));
    assert.deepEqual(
      accept(4).changed.map((lease) => [lease.id, lease.fence]),
      [['l_1', LAST + 1]],
    );
    assert.deepEqual(accept(6), NOTHING);
  }
});

test('leases that cannot be accepted are left out without an error', () => {
  const good = pending('l_good', 8, ['good'], { reservedFor: 'm_ana' });
  const leases = [
    pending('l_expired', 1, ['a'], { reservedFor: 'm_ana', expiresAt: NOW }),
    pending('l_sams', 2, ['b']),
    live('l_live', 3, ['c'], anas),
    // Pending for ana, but another session has a live lease on part of it.
    pending('l_overlap', 4, ['d/**', 'e'], { reservedFor: 'm_ana' }),
    live('l_blocker', 5, ['D/x'], { ...anas, holder: 'agent:claude-code:s_9' }),
    good,
  ];
  const ids = ['l_none', ...leases.map((lease) => lease.id)];
  for (const claimant of [ANA, ANA_PERSON]) {
    const change = value(acceptLeases(table(leases), claimant, ids));
    assert.deepEqual(
      change.changed.map((lease) => [lease.id, lease.fence]),
      [['l_good', LAST + 1]],
    );
    assert.deepEqual(change.ended, []);
    assert.equal(change.lastFence, LAST + 1);
  }
  assert.deepEqual(value(acceptLeases(table(leases), ANA, ['l_none', 'l_live'])), NOTHING);
  assert.deepEqual(value(acceptLeases(table(leases), ANA, [])), NOTHING);
});

/** The parts of a change that show where the globs went. */
const placed = ({ changed, ended, lastFence }: LeaseChange) => ({
  changed: changed.map((lease) => [lease.id, lease.fence, lease.globs]),
  ended,
  lastFence,
});

test('an accepted lease takes its globs from the live leases the session holds', () => {
  const left = pending('l_new', 6, ['A', 'b', 'c/**'], { reservedFor: 'm_ana' });
  const leases = [
    live('l_part', 8, ['x', 'a', 'c/d'], anas),
    live('l_whole', 3, ['B'], anas),
    live('l_other', 4, ['y'], anas),
    left,
  ];
  for (const order of [leases, leases.toReversed()]) {
    const change = value(acceptLeases(table(order), ANA, ['l_new']));
    assert.deepEqual(placed(change), {
      changed: [
        ['l_new', LAST + 1, ['A', 'b', 'c/**']],
        // `c/d` only overlaps, so it stays.
        ['l_part', 8, ['x', 'c/d']],
      ],
      ended: ['l_whole'],
      lastFence: LAST + 1,
    });
    assert.deepEqual(change.changed[1], { ...leases[0], globs: ['x', 'c/d'] });
  }
});

test('of two leases accepted together, the one with the later fence takes the shared globs', () => {
  const leases = [
    pending('l_1', 3, ['a', 'x'], { reservedFor: 'm_ana' }),
    pending('l_2', 4, ['A', 'b'], { reservedFor: 'm_ana' }),
    pending('l_3', 5, ['X'], { reservedFor: 'm_ana' }),
  ];
  for (const ids of [
    ['l_1', 'l_2'],
    ['l_2', 'l_1'],
  ]) {
    assert.deepEqual(placed(value(acceptLeases(table(leases), ANA, ids))), {
      changed: [
        ['l_1', LAST + 1, ['x']],
        ['l_2', LAST + 2, ['A', 'b']],
      ],
      ended: [],
      lastFence: LAST + 2,
    });
  }
  // With nothing left, the first one has been accepted and has ended at once.
  assert.deepEqual(placed(value(acceptLeases(table(leases), ANA, ['l_3', 'l_2', 'l_1']))), {
    changed: [
      ['l_2', LAST + 2, ['A', 'b']],
      ['l_3', LAST + 3, ['X']],
    ],
    ended: ['l_1'],
    lastFence: LAST + 3,
  });
});

test('an accepted lease ends no sooner than the leases its globs came from', () => {
  const held = [
    live('l_1', 3, ['a'], { ...anas, expiresAt: at(200) }),
    pending('l_2', 4, ['a', 'b'], { reservedFor: 'm_ana' }),
  ];
  const together = [
    pending('l_1', 3, ['a'], { reservedFor: 'm_ana', expiresAt: at(200) }),
    pending('l_2', 4, ['a', 'b'], { reservedFor: 'm_ana' }),
  ];
  for (const leases of [held, together]) {
    const { changed, ended } = value(acceptLeases(table(leases), ANA, ['l_1', 'l_2']));
    assert.deepEqual(ended, ['l_1']);
    assert.deepEqual(
      changed.map((lease) => [lease.id, lease.expiresAt]),
      [['l_2', at(200)]],
    );
  }
});

test('no glob moves when a person accepts', () => {
  const leases = [
    pending('l_1', 3, ['a', 'x'], { reservedFor: 'm_ana' }),
    pending('l_2', 4, ['a', 'b'], { reservedFor: 'm_ana' }),
  ];
  assert.deepEqual(placed(value(acceptLeases(table(leases), ANA_PERSON, ['l_1', 'l_2']))), {
    changed: [
      ['l_1', LAST + 1, ['a', 'x']],
      ['l_2', LAST + 2, ['a', 'b']],
    ],
    ended: [],
    lastFence: LAST + 2,
  });
});

// Writing.

test('a write needs the exact current fence of a live lease that covers it', () => {
  const mine = live('l_1', 7, ['src/api/**', 'docs/*']);
  const stale = (presented: number, leaseId = 'l_1') => ({ leaseId, presented });
  const rows: [name: string, lease: Lease, claimant: Claimant, LeaseProof, stale: boolean][] = [
    ['the exact fence', mine, SAM, proof('l_1', 7), false],
    ['one lower', mine, SAM, proof('l_1', 6), true],
    ['one higher', mine, SAM, proof('l_1', 8), true],
    ['a lease nobody knows', mine, SAM, proof('l_none', 7), true],
    ['expired', { ...mine, expiresAt: NOW }, SAM, proof('l_1', 7), true],
    ['pending', { ...mine, state: 'pending', reservedFor: 'm_sam' }, SAM, proof('l_1', 7), true],
    ["another session's", mine, SAM_CODEX, proof('l_1', 7), true],
    ["another member's", mine, ANA, proof('l_1', 7), true],
    ['by the person, not their session', mine, SAM_PERSON, proof('l_1', 7), true],
  ];
  for (const [name, lease, claimant, shown, isStale] of rows) {
    for (const path of ['src/api/a.ts', 'src/api', 'SRC/Api/b/c.ts', 'docs/a.md']) {
      const result = checkWrite(table([lease]), claimant, [path], freeze([shown]));
      if (isStale) fails(result, 'staleFence', stale(shown.fence, shown.leaseId), name);
      else assert.deepEqual(value(result), [{ id: 'l_1', expiresAt: at(20) }], name);
    }
  }
});

test('a write without a relevant proof needs a lease', () => {
  const mine = live('l_1', 7, ['src/api/**']);
  const rows: [name: string, paths: string[], proofs: LeaseProof[], missing: string[]][] = [
    ['no proof, even for a lease you hold', ['src/api/a.ts'], [], ['src/api/a.ts']],
    ['a current proof for other files', ['docs/a.md'], [proof('l_1', 7)], ['docs/a.md']],
    ['a stale proof for other files', ['docs/a.md'], [proof('l_1', 6)], ['docs/a.md']],
    [
      'every path without a lease, in order, once',
      ['z.ts', 'src/api/a.ts', 'b.ts', 'z.ts', 'a.ts'],
      [proof('l_1', 7)],
      ['z.ts', 'b.ts', 'a.ts'],
    ],
    ['paths that differ only in case', ['a.ts', 'A.ts', 'a.ts'], [], ['a.ts', 'A.ts']],
  ];
  for (const [name, paths, proofs, missing] of rows) {
    fails(checkWrite(table([mine]), SAM, paths, proofs), 'leaseRequired', { paths: missing }, name);
  }
  fails(checkWrite(table([]), SAM, ['a'], []), 'leaseRequired', { paths: ['a'] });
  // The server still knows these leases, so it can tell that they never covered this path.
  for (const over of [
    { expiresAt: NOW },
    { state: 'pending', reservedFor: 'm_sam' },
    anas,
  ] satisfies Partial<Lease>[]) {
    const ended = table([{ ...mine, ...over }]);
    fails(checkWrite(ended, SAM, ['docs/a.md'], [proof('l_1', 7)]), 'leaseRequired', {
      paths: ['docs/a.md'],
    });
  }
});

test('a stale proof does no harm when a current lease covers the path', () => {
  const leases = [live('l_1', 7, ['src/**'])];
  for (const proofs of [
    [proof('l_none', 1), proof('l_1', 6), proof('l_1', 7)],
    [proof('l_1', 7), proof('l_1', 6), proof('l_none', 1)],
  ]) {
    assert.deepEqual(value(checkWrite(table(leases), SAM, ['src/a.ts'], proofs)), [
      { id: 'l_1', expiresAt: at(20) },
    ]);
  }
});

test('the first relevant stale proof is reported, in the order sent', () => {
  const leases = [live('l_1', 7, ['src/**']), live('l_2', 8, ['docs/**'])];
  const rows: [proofs: LeaseProof[], leaseId: Id, presented: number][] = [
    [[proof('l_1', 5), proof('l_none', 9)], 'l_1', 5],
    [[proof('l_none', 9), proof('l_1', 5)], 'l_none', 9],
    [[proof('l_2', 1), proof('l_1', 5)], 'l_1', 5],
    [[proof('l_1', 9), proof('l_1', 5)], 'l_1', 9],
  ];
  for (const [proofs, leaseId, presented] of rows) {
    fails(checkWrite(table(leases), SAM, ['src/a.ts'], proofs), 'staleFence', {
      leaseId,
      presented,
    });
  }
});

test("a write inside or above another's lease conflicts", () => {
  const params = (globs: string[], over: Partial<ErrorParams['leaseConflict']> = {}) => ({
    globs,
    holderName: 'ana',
    holderClient: 'codex' as const,
    expiresAt: at(20),
    ...over,
  });
  const globs = ['src/api/v1/**', 'SRC/web/*.ts', 'docs/a.md', '**/*.css'];
  const anasLease = live('l_1', 3, globs, anas);
  const rows: [path: string, below: string[]][] = [
    ['src', ['src/api/v1/**', 'SRC/web/*.ts']],
    ['Src/Api', ['src/api/v1/**']],
    ['src/api/v1', ['src/api/v1/**']],
    ['src/api/v1/x.css', ['src/api/v1/**', '**/*.css']],
    ['src/web/a.ts', ['SRC/web/*.ts']],
    ['src/web', ['SRC/web/*.ts']],
    ['docs', ['docs/a.md']],
    ['docs/a.md', ['docs/a.md']],
  ];
  for (const [path, below] of rows) {
    fails(checkWrite(table([anasLease]), SAM, [path], []), 'leaseConflict', params(below), path);
  }
  for (const path of ['sr', 'docs/b.md', 'src/api/v2', 'lib']) {
    fails(checkWrite(table([anasLease]), SAM, [path], []), 'leaseRequired', { paths: [path] });
  }

  const handedOff = pending('l_1', 3, ['a/**'], { reservedFor: 'm_ana' });
  const nameless = live('l_1', 3, ['a/**'], { ...anas, memberId: 'm_gone' });
  const samsOther = live('l_1', 3, ['a/**'], { holder: SAM_CODEX.principal });
  const cases: [Lease, Partial<ErrorParams['leaseConflict']>][] = [
    [handedOff, { holderClient: null }],
    [nameless, { holderName: 'unknown' }],
    [samsOther, { holderName: 'sam' }],
  ];
  for (const [lease, over] of cases) {
    fails(checkWrite(table([lease]), SAM, ['a/x'], []), 'leaseConflict', params(['a/**'], over));
  }
  // A lease that is pending for you is not yours to use yet, but it is nobody else's either.
  fails(checkWrite(table([pending('l_1', 3, ['a/**'])]), SAM, ['a/x'], []), 'leaseRequired', {
    paths: ['a/x'],
  });
});

test("another's live lease stops a covered write too, and the lowest fence is reported", () => {
  const leases = [
    live('l_mine', 1, ['src']),
    live('l_a', 9, ['src/a/**'], anas),
    live('l_b', 5, ['src/b/**'], { ...anas, expiresAt: at(9) }),
  ];
  for (const order of [leases, leases.toReversed()]) {
    fails(checkWrite(table(order), SAM, ['src'], [proof('l_mine', 1)]), 'leaseConflict', {
      globs: ['src/b/**'],
      holderName: 'ana',
      holderClient: 'codex',
      expiresAt: at(9),
    });
  }
});

test('a pending lease of another member stops a covered write only if it is newer', () => {
  const mine = live('l_1', 5, ['src/a.ts']);
  const write = (fence: number, proofs: LeaseProof[]) =>
    checkWrite(table([anasPending(fence), mine]), SAM, ['src/a.ts'], proofs);
  assert.deepEqual(value(write(4, [proof('l_1', 5)])), [{ id: 'l_1', expiresAt: at(20) }]);
  fails(write(6, [proof('l_1', 5)]), 'leaseConflict', ANAS_PENDING);
  // Without a lease that covers the path, an older one stops the write as well.
  fails(write(4, []), 'leaseConflict', ANAS_PENDING);
});

test("a covered write to a folder conflicts with any lease of another's below it", () => {
  for (const fence of [4, 6]) {
    for (const over of [anas, claimedByAna]) {
      const below = live('l_ana', fence, ['src/api/*.ts'], {
        ...over,
        state: over === anas ? 'live' : 'pending',
      });
      const leases = [live('l_1', 5, ['src', 'src/api']), below];
      for (const path of ['src', 'src/api']) {
        fails(checkWrite(table(leases), SAM, [path], [proof('l_1', 5)]), 'leaseConflict', {
          globs: ['src/api/*.ts'],
          holderName: 'ana',
          holderClient: over === anas ? 'codex' : null,
          expiresAt: at(20),
        });
      }
    }
  }
});

test('of several leases that cover a path, the one with the highest fence counts', () => {
  const [wide, narrow] = [live('l_1', 3, ['src/**']), live('l_2', 8, ['src/a.ts'])];
  const [low, high] = [proof('l_1', 3), proof('l_2', 8)];
  const between = pending('l_ana', 5, ['src/a.ts'], claimedByAna);
  const write = (leases: Lease[], ...proofs: LeaseProof[]) =>
    checkWrite(table(leases), SAM, ['src/a.ts'], proofs);
  const used = (id: Id) => [{ id, expiresAt: at(20) }];

  assert.deepEqual(value(write([wide, narrow], low, high)), used('l_2'));
  assert.deepEqual(value(write([narrow, wide], high, low)), used('l_2'));
  // Only a lease with a good proof counts.
  assert.deepEqual(value(write([wide, narrow], low)), used('l_1'));
  assert.deepEqual(value(write([wide, narrow], low, proof('l_2', 9))), used('l_1'));

  assert.deepEqual(value(write([wide, narrow, between], low, high)), used('l_2'));
  fails(write([wide, narrow, between], low), 'leaseConflict', {
    globs: ['src/a.ts'],
    holderName: 'ana',
    holderClient: null,
    expiresAt: at(20),
  });
});

test('for one path, a stale fence comes before a conflict', () => {
  const leases = [live('l_1', 8, ['src/**'], anas)];
  fails(checkWrite(table(leases), SAM, ['src/a.ts'], [proof('l_1', 7)]), 'staleFence', {
    leaseId: 'l_1',
    presented: 7,
  });
});

test('the first path that fails decides', () => {
  const leases = [
    live('l_mine', 7, ['mine/**']),
    live('l_old', 8, ['old/**']),
    live('l_ana', 9, ['ana/**'], anas),
  ];
  const proofs = [proof('l_mine', 7), proof('l_old', 6)];
  const check = (...paths: string[]) => checkWrite(table(leases), SAM, paths, proofs);
  const conflict: ErrorParams['leaseConflict'] = {
    globs: ['ana/**'],
    holderName: 'ana',
    holderClient: 'codex',
    expiresAt: at(20),
  };
  const stale = { leaseId: 'l_old', presented: 6 };

  fails(check('mine/a', 'old/a', 'ana/a', 'free'), 'staleFence', stale);
  fails(check('mine/a', 'ana/a', 'old/a', 'free'), 'leaseConflict', conflict);
  // Only the paths whose own answer is `leaseRequired` are listed.
  fails(check('free', 'old/a', 'ana/a', 'mine/a', 'also-free'), 'leaseRequired', {
    paths: ['free', 'also-free'],
  });
});

test('an allowed write names each lease it used, once, in the order first needed', () => {
  const leases = [
    live('l_1', 1, ['a/**'], { expiresAt: at(5) }),
    live('l_2', 2, ['b/**'], { expiresAt: at(6) }),
    live('l_3', 3, ['c/**']),
  ];
  const proofs = [proof('l_3', 3), proof('l_1', 1), proof('l_2', 2), proof('l_1', 1)];
  assert.deepEqual(value(checkWrite(table(leases), SAM, ['b/x', 'a/x', 'b/y'], proofs)), [
    { id: 'l_2', expiresAt: at(6) },
    { id: 'l_1', expiresAt: at(5) },
  ]);
  assert.deepEqual(value(checkWrite(table(leases), SAM, [], proofs)), []);
  assert.deepEqual(value(checkWrite(table([]), SAM, [], [])), []);
});

test('a lease that moved to another session takes the right to write with it', () => {
  const before = table([live('l_1', 3, ['a'])]);
  const waiting = apply(before, value(handOffLeases(before, SAM, ['l_1'], 'm_ana')));
  fails(checkWrite(waiting, SAM, ['a'], [proof('l_1', 3)]), 'staleFence', {
    leaseId: 'l_1',
    presented: 3,
  });
  const after = apply(waiting, value(acceptLeases(waiting, ANA, ['l_1'])));
  fails(checkWrite(after, SAM, ['a'], [proof('l_1', 3)]), 'staleFence', {
    leaseId: 'l_1',
    presented: 3,
  });
  value(checkWrite(after, ANA, ['a'], [proof('l_1', LAST + 1)]));
});

const step = (from: LeaseTable, result: Result<LeaseChange, Failure>) => apply(from, value(result));

test('two pending leases on the same files do not block the lease that came between them', () => {
  let room = table([]);
  room = step(room, claimLease(room, SAM_PERSON, claim(['src/a'], { leaseId: 'l_old' })));
  room = step(room, claimLease(room, SAM, claim(['src/**'], { leaseId: 'l_wide' })));
  room = step(room, claimLease(room, SAM, claim(['src/a', 'z'], { leaseId: 'l_new' })));
  room = step(room, claimLease(room, SAM, claim(['z'], { leaseId: 'l_z' })));
  room = step(room, endSessionLeases(room, SAM_SESSION, 'pending'));
  // Sam does this himself. While they are live, his session would hand `l_new` on as well.
  room = step(room, handOffLeases(room, SAM_PERSON, ['l_wide'], 'm_ana'));
  assert.deepEqual(
    room.leases
      .filter((lease) => lease.id !== 'l_z')
      .map((lease) => [lease.id, lease.state, lease.reservedFor, lease.globs])
      .toSorted(),
    [
      ['l_new', 'pending', 'm_sam', ['src/a']],
      ['l_old', 'pending', 'm_sam', ['src/a']],
      ['l_wide', 'pending', 'm_ana', ['src/**']],
    ],
  );

  // Sam's newest claim goes first.
  const taken = value(claimLease(room, SAM, claim(['src/a'])));
  assert.deepEqual(
    [taken.outcome, taken.lease.id, taken.ended],
    ['taken-over', 'l_new', ['l_old']],
  );
  room = apply(room, taken);
  value(checkWrite(room, SAM, ['src/a'], [proof('l_new', taken.lease.fence)]));
  room = step(room, releaseLease(room, 'm_sam', 'l_new'));

  // Then ana accepts and writes.
  const accepted = value(acceptLeases(room, ANA, ['l_wide']));
  assert.equal(accepted.changed.length, 1);
  room = apply(room, accepted);
  value(checkWrite(room, ANA, ['src/a', 'src'], [proof('l_wide', accepted.lastFence)]));
});

test('part of a wider lease can be handed off, accepted and written to', () => {
  for (const ids of [['l_wide', 'l_part'], ['l_part']]) {
    let room = table([]);
    room = step(room, claimLease(room, SAM, claim(['src/**'], { leaseId: 'l_wide' })));
    room = step(room, claimLease(room, SAM, claim(['src/api/**'], { leaseId: 'l_part' })));
    room = step(room, handOffLeases(room, SAM, ['l_part'], 'm_ana'));
    for (const path of ['src/api/x', 'src/web/x']) {
      const old = [proof('l_part', LAST + 2), proof('l_wide', LAST + 1)];
      fails(checkWrite(room, SAM, [path], old), 'staleFence', {
        leaseId: path === 'src/api/x' ? 'l_part' : 'l_wide',
        presented: path === 'src/api/x' ? LAST + 2 : LAST + 1,
      });
    }
    const accepted = value(acceptLeases(room, ANA, ids));
    assert.equal(accepted.changed.length, ids.length);
    room = apply(room, accepted);
    const part = room.leases.find((lease) => lease.id === 'l_part') ?? assert.fail('no lease');
    assert.deepEqual(value(checkWrite(room, ANA, ['src/api/x'], [proof('l_part', part.fence)])), [
      { id: 'l_part', expiresAt: at(60) },
    ]);
  }
});

test('what a session claims inside its own pending lease can be handed on and used', () => {
  let room = table([]);
  room = step(room, claimLease(room, SAM_PERSON, claim(['src/**'], { leaseId: 'l_wide' })));
  room = step(room, claimLease(room, SAM, claim(['src/a.ts'], { leaseId: 'l_file' })));
  room = step(room, handOffLeases(room, SAM, ['l_file'], 'm_ana'));

  // While it waits for ana, sam can neither take his wide claim over nor start a new one there.
  const waiting = { globs: ['src/a.ts'], holderName: 'ana', holderClient: null, expiresAt: at(30) };
  for (const globs of [['src/**'], ['src/a.ts']]) {
    fails(claimLease(room, SAM, claim(globs)), 'leaseConflict', waiting);
  }
  assert.equal(value(claimLease(room, ANA, claim(['src/a.ts']))).outcome, 'taken-over');

  room = step(room, acceptLeases(room, ANA, ['l_file']));
  const file = room.leases.find((lease) => lease.id === 'l_file') ?? assert.fail('no lease');
  assert.deepEqual([file.state, file.holder, file.fence], ['live', ANA.principal, LAST + 3]);
  const anasProof = [proof('l_file', LAST + 3)];
  assert.deepEqual(value(checkWrite(room, ANA, ['src/a.ts'], anasProof)), [
    { id: 'l_file', expiresAt: at(60) },
  ]);
  assert.equal(value(claimLease(room, ANA, claim(['src/a.ts']))).outcome, 'renewed');

  const held = { ...waiting, holderClient: 'codex', expiresAt: at(60) } as const;
  for (const globs of [['src/**'], ['src/a.ts']]) {
    fails(claimLease(room, SAM, claim(globs)), 'leaseConflict', held);
  }
  fails(checkWrite(room, SAM, ['src/a.ts'], []), 'leaseConflict', held);
  fails(checkWrite(room, SAM, ['src/a.ts'], [proof('l_file', LAST + 2)]), 'staleFence', {
    leaseId: 'l_file',
    presented: LAST + 2,
  });

  // Once ana is done, sam's wide claim is his to use again.
  room = step(room, releaseLease(room, 'm_ana', 'l_file'));
  assert.equal(value(claimLease(room, SAM, claim(['src/**']))).outcome, 'taken-over');
});

// Tasks.

test('a task goes to the first who asks, unless it is free or the asker knows who has it', () => {
  const rows: [now: Id | null, expected: Id | null, next: Id | null, refused: string | null][] = [
    [null, null, 'm_sam', null],
    ['m_ana', 'm_ana', 'm_sam', null],
    ['m_ana', 'm_ana', null, null],
    // It has become free since.
    [null, 'm_ana', 'm_sam', null],
    ['m_ana', null, 'm_sam', 'ana'],
    ['m_ana', 'm_kim', 'm_sam', 'ana'],
    ['m_ana', 'm_kim', null, 'ana'],
    ['m_sam', null, 'm_sam', 'sam'],
    ['m_gone', null, 'm_sam', 'unknown'],
  ];
  for (const [assigneeId, expectedAssigneeId, next, refused] of rows) {
    const label = `${assigneeId}, ${expectedAssigneeId}, ${next}`;
    const result = claimTask(
      freeze({ id: 't_1', assigneeId }),
      freeze({ assigneeId: next, expectedAssigneeId }),
      NAMES,
    );
    if (refused === null) assert.deepEqual(value(result), { assigneeId: next }, label);
    else fails(result, 'alreadyClaimed', { taskId: 't_1', assigneeName: refused }, label);
  }
});

// Approvals.

const APPROVAL: Approval = freeze({
  id: 'a_1',
  subject: { actionClass: 'destructive', operation: 'recursive-delete', paths: ['build'] },
  callHash: `hmac-sha256:${'5f'.repeat(32)}`,
  state: 'pending',
  requestedBy: 'agent:claude-code:s_1',
  onBehalfOf: 'human:m_sam',
  requestedAt: at(-10),
  expiresAt: at(100),
  decidedBy: null,
  decidedAt: null,
  soleHumanSelfApproval: false,
});
const APPROVE = freeze({
  state: 'approved',
  decidedBy: 'human:m_ana',
  soleHumanSelfApproval: false,
} as const);
const DENY = freeze({
  state: 'denied',
  decidedBy: 'human:m_kim',
  soleHumanSelfApproval: false,
} as const);

test('a pending approval is settled with who, when and how', () => {
  const alone = freeze({
    state: 'approved',
    decidedBy: 'human:m_sam',
    soleHumanSelfApproval: true,
  } as const);
  for (const decision of [APPROVE, DENY, alone]) {
    const settled = value(settleApproval(APPROVAL, decision, NOW));
    assert.deepEqual(settled, { ...APPROVAL, ...decision, decidedAt: NOW });
  }
});

test('an approval that is closed or has expired cannot be decided', () => {
  const closed: ApprovalState[] = ['approved', 'denied', 'expired', 'used'];
  for (const state of closed) {
    for (const decision of [APPROVE, DENY]) {
      const result = settleApproval(freeze({ ...APPROVAL, state }), decision, NOW);
      fails(result, 'alreadyDecided', { what: 'approval' }, state);
    }
  }
  for (const [expiresAt, open] of [
    [at(0, -1), false],
    [at(0), false],
    [at(0, 1), true],
  ] as const) {
    const result = settleApproval(freeze({ ...APPROVAL, expiresAt }), APPROVE, NOW);
    if (open) assert.equal(value(result).state, 'approved');
    else fails(result, 'alreadyDecided', { what: 'approval' }, expiresAt);
  }
});

// Races.

test('two members race for one lease, one task and one approval, and one wins', () => {
  const both = [
    { claimant: SAM, name: 'sam', client: 'claude-code', decision: APPROVE },
    { claimant: ANA, name: 'ana', client: 'codex', decision: DENY },
  ] as const;
  for (const [first, second] of [both, both.toReversed()] as (typeof both)[]) {
    const empty = table([]);
    const won = value(claimLease(empty, first.claimant, claim(['src/**'], { leaseId: 'l_1' })));
    const late = claim(['src/a.ts'], { leaseId: 'l_2' });
    fails(claimLease(apply(empty, won), second.claimant, late), 'leaseConflict', {
      globs: ['src/**'],
      holderName: first.name,
      holderClient: first.client,
      expiresAt: at(60),
    });

    const take = (memberId: Id) => ({ assigneeId: memberId, expectedAssigneeId: null });
    const task = value(
      claimTask({ id: 't_1', assigneeId: null }, take(first.claimant.memberId), NAMES),
    );
    fails(
      claimTask({ id: 't_1', ...task }, take(second.claimant.memberId), NAMES),
      'alreadyClaimed',
      { taskId: 't_1', assigneeName: first.name },
    );

    const settled = value(settleApproval(APPROVAL, first.decision, NOW));
    assert.equal(settled.state, first.decision.state);
    fails(settleApproval(freeze(settled), second.decision, NOW), 'alreadyDecided', {
      what: 'approval',
    });
  }
});

// The order of the table.

test('the order of the leases in the table never changes an answer', () => {
  const leases = [
    live('l_1', 11, ['a/**', 'b']),
    live('l_2', 3, ['c']),
    pending('l_3', 9, ['d']),
    pending('l_4', 5, ['d'], claimedBySam),
    live('l_5', 7, ['ana/**'], anas),
    pending('l_6', 6, ['ana/x', 'top/y/z'], claimedByAna),
    live('l_7', 2, ['old/**'], { expiresAt: at(-1) }),
  ];
  const orders = [
    [0, 1, 2, 3, 4, 5, 6],
    [6, 5, 4, 3, 2, 1, 0],
    [3, 0, 5, 6, 1, 4, 2],
    [2, 4, 6, 0, 3, 5, 1],
    [5, 3, 1, 6, 4, 2, 0],
    [1, 6, 0, 4, 2, 3, 5],
    [4, 2, 5, 1, 6, 0, 3],
  ];
  const all = leases.map((lease) => proof(lease.id, lease.fence));
  const asks: [name: string, ask: (t: LeaseTable) => Result<unknown, Failure>][] = [
    ['grant', (t) => claimLease(t, SAM, claim(['b', 'c', 'new']))],
    ['renew', (t) => claimLease(t, SAM, claim(['c']))],
    ['take over', (t) => claimLease(t, SAM, claim(['d']))],
    ['conflict', (t) => claimLease(t, SAM, claim(['**']))],
    ['person', (t) => claimLease(t, ANA_PERSON, claim(['ana/x', 'top/y/z']))],
    ['release', (t) => releaseLease(t, 'm_sam', 'l_1')],
    ['break', (t) => breakLease(t, 'l_6')],
    ['end, release', (t) => endSessionLeases(t, SAM_SESSION, 'release')],
    ['end, pending', (t) => endSessionLeases(t, SAM_SESSION, 'pending')],
    ['hand off', (t) => handOffLeases(t, SAM, ['l_1', 'l_3', 'l_2'], 'm_ana')],
    ['accept', (t) => acceptLeases(t, SAM_CODEX, ['l_3'])],
    ['write', (t) => checkWrite(t, SAM, ['c', 'a/x', 'b'], all)],
    ['write, conflict', (t) => checkWrite(t, SAM, ['ana/x'], [])],
    ['write above', (t) => checkWrite(t, SAM, ['top'], [])],
    ['write, stale', (t) => checkWrite(t, SAM, ['old/x'], all)],
  ];
  for (const [name, ask] of asks) {
    const expected = ask(table(leases));
    for (const order of orders) {
      const shuffled = order.map((i) => leases[i] ?? assert.fail(`no lease ${i}`));
      assert.deepEqual(ask(table(shuffled)), expected, `${name}: ${order}`);
    }
  }
});

// Everything together.

/** A small generator with a constant seed, so every run takes the same steps. */
function generator(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 8) % below;
  };
}

test('over a long sequence, no two holders can write to one path and no old proof works', () => {
  const random = generator(20_270_304);
  const pick = <T>(items: readonly T[]): T => items[random(items.length)] ?? assert.fail('empty');
  const members = ['m_sam', 'm_ana', 'm_kim'];
  const claimants = members.flatMap((memberId): Claimant[] => [
    { principal: `human:${memberId}`, memberId },
    { principal: `agent:claude-code:${memberId}_1`, memberId },
    { principal: `agent:codex:${memberId}_2`, memberId },
  ]);
  const pool = [
    'src/**',
    'src/api/**',
    'SRC/api/**',
    'src/api/a.ts',
    'src/web/*',
    'src/web/*.ts',
    '**/*.md',
    'docs/**',
    'docs/a.md',
    'lib/*',
    'lib/x',
    'Lib/X',
    'test/a*',
    'test/*b',
    'test/c',
    'caf\u00e9/*',
    'cafe\u0301/*',
  ];
  /** A path the glob matches. */
  const sample = (glob: string) => glob.replaceAll('**', 'x').replaceAll('*', 'x');
  for (const glob of pool) assert.ok(globMatches(glob, sample(glob)), glob);

  type Grant = { proof: LeaseProof; holder: Claimant; paths: string[] };
  let now = 0;
  let state = table([], { lastFence: 0 });
  const fences = new Set<number>();
  const current = new Map<string, Grant>();
  const retired: Grant[] = [];
  const handoffs: { to: Id; ids: Id[] }[] = [];
  const seen = new Map<string, number>();
  const count = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1);

  const isLive = (lease: Lease) => lease.state === 'live' && lease.expiresAt > state.now;
  const mustFail = ({ proof: old, holder, paths }: Grant) => {
    for (const path of paths) {
      const result = checkWrite(state, holder, [path], [old]);
      assert.equal(result.ok, false, `${old.leaseId} with fence ${old.fence} still works`);
      if (!state.leases.some((lease) => lease.id === old.leaseId)) {
        fails(result, 'staleFence', { leaseId: old.leaseId, presented: old.fence });
      }
    }
  };

  for (let step = 0; step < 4000; step++) {
    now += random(4);
    // The store drops expired leases only now and then, so the table usually still has some.
    const leases = state.leases.filter((lease) => step % 40 !== 0 || lease.expiresAt > at(now));
    state = table([...leases], { lastFence: state.lastFence, now: at(now) });

    const claimant = pick(claimants);
    const { principal, memberId } = claimant;
    const known = state.leases.length > 0 ? pick(state.leases) : undefined;
    const existing = known?.id ?? 'l_none';
    const action = random(100);
    let name: string;
    let run: (from: LeaseTable) => Result<LeaseChange & { outcome?: string }, Failure>;
    if (action < 55) {
      name = 'claim';
      const some = Array.from({ length: 1 + random(3) }, () => pick(pool));
      const globs = known !== undefined && random(3) === 0 ? known.globs : some;
      const ask = claim([...globs], { leaseId: `l_${step}`, minutes: 1 + random(60) });
      run = (from) => claimLease(from, claimant, ask);
    } else if (action < 62) {
      name = 'release';
      run = (from) => releaseLease(from, memberId, existing);
    } else if (action < 66) {
      name = 'break';
      run = (from) => breakLease(from, existing);
    } else if (action < 74 && principal.startsWith('agent:')) {
      name = 'end';
      const mode = pick(['release', 'pending'] as const);
      run = (from) => endSessionLeases(from, principal as AgentPrincipal, mode);
    } else if (action < 86) {
      name = 'hand off';
      const to = pick(members);
      const mine = state.leases.filter(
        (lease) => (lease.reservedFor ?? lease.memberId) === memberId,
      );
      const ids = mine.filter(() => random(2) === 0).map((lease) => lease.id);
      handoffs.push({ to, ids });
      run = (from) => handOffLeases(from, claimant, ids, to);
    } else {
      name = 'accept';
      const open = handoffs.slice(-6).filter(({ to, ids }) => to === memberId && ids.length > 0);
      const ids = open.length > 0 ? pick(open).ids : [existing];
      run = (from) => acceptLeases(from, claimant, ids);
    }

    const result = run(state);
    const reversed = table(state.leases.toReversed(), { lastFence: state.lastFence, now: at(now) });
    assert.deepEqual(run(reversed), result, `step ${step}: ${name}, in another order`);
    if (!result.ok) {
      count(`${name}: ${result.code}`);
    } else {
      const change = result.value;
      const moved = change.changed.length + change.ended.length > 0;
      count(`${name}: ${change.outcome ?? (moved ? 'changed' : 'nothing')}`);
      let highest = state.lastFence;
      for (const lease of change.changed) {
        const old = state.leases.find(({ id }) => id === lease.id);
        if (old !== undefined && old.expiresAt > state.now && ['claim', 'accept'].includes(name)) {
          assert.ok(lease.expiresAt >= old.expiresAt, `step ${step}: ${lease.id} was cut short`);
        }
        const newHolder =
          lease.state === 'live' && (old?.state !== 'live' || old.holder !== lease.holder);
        if (old?.fence === lease.fence) {
          assert.ok(!newHolder, `step ${step}: ${lease.id} got a holder without a new fence`);
          continue;
        }
        assert.ok(lease.fence > state.lastFence, `step ${step}: fence ${lease.fence} went back`);
        assert.ok(!fences.has(lease.fence), `step ${step}: fence ${lease.fence} was used before`);
        fences.add(lease.fence);
        highest = Math.max(highest, lease.fence);
      }
      assert.equal(change.lastFence, highest, `step ${step}: lastFence`);
      state = apply(state, change);
    }

    const holding = state.leases.filter(isLive);
    const keys = holding.flatMap((lease) => lease.globs.map(globKey));
    assert.equal(new Set(keys).size, keys.length, `step ${step}: ${name}: a glob in two leases`);
    holding.forEach((a, i) => {
      for (const b of holding.slice(i + 1)) {
        const clash =
          a.holder !== b.holder && a.globs.some((x) => b.globs.some((y) => globsOverlap(x, y)));
        assert.ok(!clash, `step ${step}: ${name}: ${a.id} and ${b.id} overlap`);
      }
    });

    for (const [key, grant] of current) {
      const { leaseId, fence } = grant.proof;
      const still = holding.some(
        (lease) =>
          lease.id === leaseId && lease.fence === fence && lease.holder === grant.holder.principal,
      );
      if (still) continue;
      current.delete(key);
      retired.push(grant);
    }
    for (const lease of holding) {
      const holder =
        claimants.find((one) => one.principal === lease.holder) ?? assert.fail(lease.holder);
      const grant = { proof: proof(lease.id, lease.fence), holder, paths: lease.globs.map(sample) };
      current.set(`${lease.id} ${lease.fence}`, grant);
      for (const path of grant.paths) {
        const written = checkWrite(state, holder, [path], [grant.proof]);
        // Only something newer that is kept for another member may be in the way.
        const blocked = state.leases.some(
          (other) =>
            other.state === 'pending' &&
            other.expiresAt > state.now &&
            other.reservedFor !== lease.memberId &&
            other.fence > lease.fence &&
            other.globs.some((glob) => globMatches(glob, path)),
        );
        if (!blocked) count('write: allowed');
        assert.equal(written.ok, !blocked, `step ${step}: ${lease.id} ${path}`);
        if (!written.ok) assert.equal(written.code, 'leaseConflict', `step ${step}: ${lease.id}`);
      }
    }
    for (const grant of retired.slice(-15)) mustFail(grant);

    // Whatever is pending can be claimed, unless a live lease or a newer pending one is in the way.
    for (const lease of state.leases) {
      if (lease.state !== 'pending' || lease.expiresAt <= state.now) continue;
      for (const session of claimants) {
        if (session.memberId !== lease.reservedFor || !session.principal.startsWith('agent:'))
          continue;
        const inTheWay = state.leases.some(
          (other) =>
            other.expiresAt > state.now &&
            (other.state === 'live'
              ? other.holder !== session.principal
              : other.reservedFor !== session.memberId && other.fence > lease.fence) &&
            other.globs.some((x) => lease.globs.some((y) => globsOverlap(x, y))),
        );
        if (inTheWay) continue;
        count('progress');
        const claimed = claimLease(state, session, claim(lease.globs));
        assert.ok(
          claimed.ok,
          `step ${step}: ${name}: ${session.principal} is stuck at ${lease.id}`,
        );
      }
    }
  }
  for (const grant of retired) mustFail(grant);

  // The sequence is worth something only if it reached every kind of answer.
  for (const what of [
    'claim: granted',
    'claim: renewed',
    'claim: taken-over',
    'claim: leaseConflict',
    'release: changed',
    'release: notFound',
    'break: changed',
    'end: changed',
    'hand off: changed',
    'hand off: notFound',
    'accept: changed',
    'accept: nothing',
    'write: allowed',
    'progress',
  ]) {
    assert.ok((seen.get(what) ?? 0) >= 10, `${what}: ${seen.get(what) ?? 0} times`);
  }
  assert.ok(retired.length >= 100);
});

test('a write to many long paths is checked in time against many long globs', () => {
  // Character by character, this took over 20 seconds. It is a few milliseconds of work.
  const LIMIT_MS = 2_000;
  const number = (i: number) => String(i).padStart(3, '0');
  const globs = Array.from({ length: 16 }, (_, i) => `*${'ß'.repeat(511)}${number(i)}`);
  const paths = Array.from({ length: 120 }, (_, i) => `${'ß'.repeat(1_020)}x${number(i)}`);
  const state = table([live('l_1', 1, globs)]);
  const start = performance.now();
  const answer = checkWrite(state, SAM, paths, [proof('l_1', 1)]);
  const took = performance.now() - start;
  fails(answer, 'leaseRequired', { paths });
  assert.ok(took < LIMIT_MS, `took ${Math.round(took)} ms`);
});
