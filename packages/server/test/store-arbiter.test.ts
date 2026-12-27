/** KC-110. The arbiter's real answers, stored and read back, step by step. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  acceptLeases,
  breakLease,
  type Claimant,
  claimLease,
  endSessionLeases,
  handOffLeases,
  type Lease,
  type LeaseChange,
  type LeaseTable,
  type Result,
  releaseLease,
} from '@koalacode/core';

import { at, byFence, newRoom, type Room } from './helpers.ts';

const SAM_CLAUDE: Claimant = { principal: 'agent:claude-code:s_1', memberId: 'm_sam' };
const SAM_CODEX: Claimant = { principal: 'agent:codex:s_2', memberId: 'm_sam' };
const SAM_PERSON: Claimant = { principal: 'human:m_sam', memberId: 'm_sam' };
const ANA_CODEX: Claimant = { principal: 'agent:codex:s_3', memberId: 'm_ana' };
const ANA_PERSON: Claimant = { principal: 'human:m_ana', memberId: 'm_ana' };

type Decide = (table: LeaseTable) => Result<LeaseChange>;

/** Runs the arbiter on the store's leases, next to a copy in memory that never sees the store. */
class SideBySide {
  leases: Lease[] = [];
  lastFence = 0;
  readonly room: Room;
  constructor(room: Room) {
    this.room = room;
  }

  /** Whether the arbiter agreed. The store and the copy have to be equal before and after. */
  step(decide: Decide, label: string): LeaseChange | null {
    const change = this.room.store.write((tx) => {
      const stored = tx.leaseTable();
      this.compare(stored, `before ${label}`);
      const answer = decide(stored);
      const copy = { leases: this.leases, lastFence: this.lastFence };
      assert.deepEqual(answer, decide({ ...stored, ...copy }), label);
      if (!answer.ok) return null;
      tx.applyLeases(answer.value);
      this.apply(answer.value);
      this.compare(tx.leaseTable(), `inside ${label}`);
      return answer.value;
    });
    this.compare(
      this.room.store.read((tx) => tx.leaseTable()),
      `after ${label}`,
    );
    return change;
  }

  private apply({ changed, ended, lastFence }: LeaseChange): void {
    const gone = new Set([...ended, ...changed.map(({ id }) => id)]);
    const kept = this.leases.filter(({ id }) => !gone.has(id));
    this.leases = byFence({ leases: [...kept, ...changed] });
    this.lastFence = lastFence;
  }

  private compare(stored: LeaseTable, label: string): void {
    assert.deepEqual(byFence(stored), this.leases, label);
    assert.equal(stored.lastFence, this.lastFence, label);
  }
}

const claim =
  (who: Claimant, leaseId: string, ...globs: string[]): Decide =>
  (table) =>
    claimLease(table, who, { leaseId, globs });

test('leases are claimed, moved, handed off, taken over and ended', (t) => {
  const both = new SideBySide(newRoom(t));
  const steps: [
    name: string,
    decide: Decide,
    leases: [id: string, state: string, fence: number][],
  ][] = [
    ['claim', claim(SAM_CLAUDE, 'l_1', 'src/**', 'Docs/**', 'lib/**'), [['l_1', 'live', 1]]],
    ['conflict', claim(ANA_CODEX, 'l_x', 'src/a.ts'), [['l_1', 'live', 1]]],
    [
      'move one glob to a new lease',
      claim(SAM_CLAUDE, 'l_2', 'docs/**'),
      [
        ['l_1', 'live', 1],
        ['l_2', 'live', 2],
      ],
    ],
    [
      'move the rest, so that the old lease ends',
      claim(SAM_CLAUDE, 'l_3', 'lib/**', 'src/**', 'test/**'),
      [
        ['l_2', 'live', 2],
        ['l_3', 'live', 3],
      ],
    ],
    [
      'renew',
      claim(SAM_CLAUDE, 'l_x', 'DOCS/**'),
      [
        ['l_2', 'live', 2],
        ['l_3', 'live', 3],
      ],
    ],
    [
      'end the session and keep its leases',
      (table) => endSessionLeases(table, 'agent:claude-code:s_1', 'pending'),
      [
        ['l_2', 'pending', 2],
        ['l_3', 'pending', 3],
      ],
    ],
    [
      'take one over from another session',
      claim(SAM_CODEX, 'l_x', 'docs/**'),
      [
        ['l_3', 'pending', 3],
        ['l_2', 'live', 4],
      ],
    ],
    [
      'hand both to ana',
      (table) => handOffLeases(table, SAM_PERSON, ['l_2', 'l_3'], 'm_ana'),
      [
        ['l_3', 'pending', 3],
        ['l_2', 'pending', 4],
      ],
    ],
    [
      'accept both at once',
      (table) => acceptLeases(table, ANA_CODEX, ['l_2', 'l_3']),
      [
        ['l_3', 'live', 5],
        ['l_2', 'live', 6],
      ],
    ],
    ['release', (table) => releaseLease(table, 'm_ana', 'l_3'), [['l_2', 'live', 6]]],
    ['break', (table) => breakLease(table, 'l_2'), []],
    ['claim after everything ended', claim(ANA_PERSON, 'l_4', 'src/**'), [['l_4', 'pending', 7]]],
  ];
  for (const [name, decide, expected] of steps) {
    both.step(decide, name);
    assert.deepEqual(
      both.leases.map(({ id, state, fence }) => [id, state, fence]),
      expected,
      name,
    );
  }
});

/** Mulberry32: small, seeded, and the same on every machine. */
function randomFrom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  const below = (end: number) => Math.floor(next() * end);
  const pick = <T>(items: readonly T[]): T => {
    const item = items[below(items.length)];
    if (item === undefined) throw new Error('nothing to pick from');
    return item;
  };
  return { below, pick };
}

const CLAIMANTS = [SAM_CLAUDE, SAM_CODEX, SAM_PERSON, ANA_CODEX, ANA_PERSON];
const GLOBS = [
  'src/**',
  'SRC/**',
  'src/a/**',
  'src/a/x.ts',
  'docs/**',
  'docs/é.md',
  'lib/*',
  'README.md',
];

for (const seed of [1, 20_261_226]) {
  test(`random steps keep the store and the arbiter equal, seed ${seed}`, (t) => {
    const { below, pick } = randomFrom(seed);
    const both = new SideBySide(newRoom(t));
    const seen = new Map<string, number>();
    const count = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1);

    for (let step = 0; step < 300; step += 1) {
      // In all less than the 30 minutes after which a pending lease expires.
      both.room.clock.now = new Date(at(step));
      const who = pick(CLAIMANTS);
      const ids = both.leases.map(({ id }) => id);
      const some = ids.filter(() => below(2) === 0);
      const globs = Array.from({ length: 1 + below(4) }, () => pick(GLOBS));
      const [toMember, session] = [
        pick(['m_sam', 'm_ana']),
        pick(['agent:claude-code:s_1', 'agent:codex:s_2', 'agent:codex:s_3'] as const),
      ];
      const actions: [name: string, decide: Decide][] = [
        ['claim', claim(who, `l_${step}`, ...globs)],
        ['claim', claim(who, `l_${step}`, ...globs)],
        ['claim', claim(who, `l_${step}`, ...globs)],
        ['claim', claim(who, `l_${step}`, ...globs)],
        ['accept', (table) => acceptLeases(table, who, ids)],
        ['hand off', (table) => handOffLeases(table, who, some, toMember)],
        ['end session', (table) => endSessionLeases(table, session, 'pending')],
        ['release', (table) => releaseLease(table, who.memberId, ids[0] ?? 'l_x')],
        ['break', (table) => breakLease(table, ids.at(-1) ?? 'l_x')],
      ];
      const [name, decide] = pick(actions);
      const before = new Map(both.leases.map((lease) => [lease.id, lease]));
      const change = both.step(decide, `step ${step}, ${name}`);
      if (change === null) count('refused');
      for (const { id, state, globs } of change?.changed ?? []) {
        const old = before.get(id);
        if (old === undefined) count('new');
        else if (old.state === 'pending' && state === 'live') count('taken over');
        else if (old.globs.length > globs.length) count('globs moved');
      }
      if ((change?.ended.length ?? 0) > 0) count('ended');
    }
    // Otherwise the steps prove less than they seem to.
    for (const what of ['refused', 'new', 'taken over', 'globs moved', 'ended']) {
      assert.ok((seen.get(what) ?? 0) >= 3, `${what}: ${seen.get(what) ?? 0}`);
    }
  });
}
