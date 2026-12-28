/** KC-113. KC-127. Leases over HTTP: who gets, keeps, gives back and breaks one, the limits, and the events. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Failure, Id, Lease } from '@koalacode/core';

import {
  addApprovals,
  added,
  addLease,
  approval,
  as,
  breakLease,
  claim,
  deeds,
  EDITORS,
  fate,
  leasesOf,
  moveTo,
  newTeam,
  release,
  setRule,
  type Team,
} from './decide-helpers.ts';
import { at, dump } from './helpers.ts';
import {
  type Answer,
  atOnce,
  call,
  events,
  HOUR,
  invalid,
  joined,
  noItem,
  ok,
  type Person,
  refused,
  refusedAs,
} from './http-helpers.ts';

const MINUTE = 60;
const conflict = (over: object = {}): Failure => ({
  code: 'leaseConflict',
  params: { globs: ['src/**'], holderName: 'ana', holderClient: 'codex', expiresAt: at(HOUR) },
  ...over,
});
const tooLong = invalid('globs', 'too-long');
const personOnly: Failure = { code: 'roleDenied', params: { reason: 'person-only' } };

/** Each is refused like this, and nothing changes. */
async function allRefused(room: Team, cases: [string, () => Promise<Answer>, Failure][]) {
  for (const [name, send, failure] of cases) {
    const before = dump(room.raw());
    refused(await send(), failure, name);
    assert.deepEqual(dump(room.raw()), before, name);
  }
}

/** What an event says about a lease. */
const facts = ({ id: leaseId, globs, fence, expiresAt }: Lease) => ({
  ...{ leaseId, globs },
  ...{ fence, expiresAt },
});
const by = (session: Id, { id }: Person, channel = 'shared') => [
  `agent:codex:${session}`,
  `human:${id}`,
  channel,
];
const byPerson = ({ id }: Person) => [`human:${id}`, `human:${id}`, 'shared'];

// Reading.

test('every lease that is not over is listed by fence, and reading ends nothing', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  addLease(room, ana, 's_ana', ['l_z', 1, 'z/**', 'a.md']);
  addLease(room, ben, 's_ben', ['l_b', 2, 'b/**'], { state: 'pending', reservedFor: ben.id });
  addLease(room, owner, 's_sam', ['l_a', 3, 'a/**'], { expiresAt: at(MINUTE) });
  const stored = room.store().read((tx) => tx.leaseTable().leases);
  assert.deepEqual(
    stored.map(({ id }) => id),
    ['l_z', 'l_b', 'l_a'],
  );
  for (const reader of [kim, ana, owner]) assert.deepEqual(await leasesOf(room, reader), stored);
  const before = dump(room.raw());
  moveTo(room, MINUTE);
  assert.deepEqual(await leasesOf(room, kim), stored.slice(0, 2));
  assert.deepEqual(dump(room.raw()), before);
});

// Claiming.

test('a claim is granted, renewed, kept for a person and taken over', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const granted: Lease = {
    id: '',
    globs: ['src/Api/**', 'docs/a.md'],
    state: 'live',
    holder: 'agent:codex:s_ana',
    memberId: ana.id,
    reservedFor: null,
    fence: 1,
    taskId: null,
    grantedAt: at(0),
    expiresAt: at(HOUR),
  };
  /** Claims, and checks the lease, the list and the one event. */
  const claims = async (
    headers: ReturnType<typeof as>,
    globs: string[],
    minutes: number | null,
    expected: Lease,
    event: (lease: Lease) => unknown[],
  ): Promise<Lease> => {
    let lease: Lease | undefined;
    const log = await added(room, async () => {
      lease = ok(await claim(room, ana, headers, globs, minutes === null ? {} : { minutes }));
    });
    assert.ok(lease);
    assert.deepEqual(lease, { ...expected, id: expected.id || lease.id });
    assert.deepEqual(
      (await leasesOf(room, ana)).find(({ id }) => id === lease?.id),
      lease,
    );
    assert.deepEqual(deeds(log), [event(lease)]);
    return lease;
  };

  const first = await claims(as('s_ana', 'a_2'), granted.globs, null, granted, (lease) => [
    ...['subagent:codex:a_2', `human:${ana.id}`, 'shared'],
    ...['lease.granted', facts(lease)],
  ]);
  const renewed = (lease: Lease) => [...by('s_ana', ana), 'lease.renewed', facts(lease)];
  moveTo(room, MINUTE);
  // Another order and spelling, and never a sooner end.
  const same = ['DOCS/a.md', 'src/api/**'];
  await claims(as('s_ana'), same, 1, first, renewed);
  const later = { ...first, expiresAt: at(MINUTE + 8 * HOUR) };
  await claims(as('s_ana'), same, 480, later, renewed);

  const kept: Lease = {
    ...granted,
    globs: ['lib/**'],
    state: 'pending',
    holder: `human:${ana.id}`,
    reservedFor: ana.id,
    fence: 2,
    grantedAt: at(MINUTE),
    expiresAt: at(31 * MINUTE),
  };
  const waiting = await claims(as(), ['lib/**'], null, kept, (lease) => [
    ...byPerson(ana),
    'lease.pending',
    { ...facts(lease), reservedFor: ana.id },
  ]);
  await claims(
    as(),
    ['bin/**'],
    5,
    { ...kept, globs: ['bin/**'], fence: 3, expiresAt: at(360) },
    (lease) => [...byPerson(ana), 'lease.pending', { ...facts(lease), reservedFor: ana.id }],
  );
  const taken: Lease = {
    ...waiting,
    state: 'live',
    holder: 'agent:codex:s_ana2',
    reservedFor: null,
    fence: 4,
    expiresAt: at(MINUTE + HOUR),
  };
  await claims(as('s_ana2'), ['lib/**'], null, taken, (lease) => [
    ...by('s_ana2', ana),
    'lease.taken-over',
    { ...facts(lease), from: `human:${ana.id}` },
  ]);
});

test('a claim is all or nothing, and conflicts with everyone but its own session', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim } = room;
  ok(await claim(room, ana, as('s_ana'), ['src/**']));
  ok(await claim(room, ana, as(), ['lib/**']));
  const lib = { globs: ['lib/**'], holderName: 'ana', holderClient: null };
  const pending = conflict({ params: { ...lib, expiresAt: at(30 * MINUTE) } });
  const viewer: Failure = {
    code: 'roleDenied',
    params: { reason: 'role', role: 'viewer', needs: [...EDITORS] },
  };
  await allRefused(room, [
    ['another member', () => claim(room, ben, as('s_ben'), ['ok.ts', 'SRC/a.ts']), conflict()],
    ['a person', () => claim(room, ben, as(), ['src']), conflict()],
    ['another session', () => claim(room, ana, as('s_ana2'), ['src/**']), conflict()],
    ['kept for someone else', () => claim(room, ben, as('s_ben'), ['lib/a.ts']), pending],
    ['a viewer', () => claim(room, kim, as('s_kim'), ['x']), viewer],
    ['an unknown task', () => claim(room, ana, as('s_ana'), ['x'], { taskId: 't_1' }), noItem],
  ]);
  ok(await claim(room, ben, as('s_ben'), ['ok.ts']));
  // Whoever holds it no longer does once it is over.
  moveTo(room, HOUR);
  const { fence } = ok(await claim(room, ben, as('s_ben'), ['src/a.ts']));
  assert.equal(fence, 4);
});

/**
 * D-113, 7: a lease that ends because of a claim gets `lease.released`,
 * and one that keeps some globs gets `lease.renewed` with those. They come before the claim's own event.
 */
test('the leases that a claim takes globs from have events too', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  addLease(room, ana, 's_ana', ['l_1', 1, 'a.ts', 'b.ts']);
  addLease(room, ana, 's_ana', ['l_2', 2, 'c.ts']);
  const log = await added(room, async () =>
    ok(await claim(room, ana, as('s_ana'), ['b.ts', 'c.ts'])),
  );
  assert.deepEqual(
    log.map(({ kind, data }) => [kind, 'globs' in data && data.globs]),
    [
      ['lease.renewed', ['a.ts']],
      ['lease.released', ['c.ts']],
      ['lease.granted', ['b.ts', 'c.ts']],
    ],
  );
  const now = (await leasesOf(room, ana)).map(({ globs, fence }) => [fence, globs]);
  assert.deepEqual(now, [
    [1, ['a.ts']],
    [3, ['b.ts', 'c.ts']],
  ]);
});

// The limits of D-113, with the numbers of D-120.

/** Two globs with 2,048 characters together, half of which are two UTF-16 units long. */
const wide = (name: string) =>
  [1, 2].map((part) => `${name}${part}/${'🐨'.repeat(512)}${'a'.repeat(509)}`);

test('one claim has at most 2,048 characters', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const globs = wide('w');
  assert.equal(Array.from(globs.join('')).length, 2048);
  await allRefused(room, [
    ['agent', () => claim(room, ana, as('s_ana'), [...globs, 'b']), tooLong],
    ['person', () => claim(room, ana, as(), [...globs, 'b']), tooLong],
  ]);
  assert.deepEqual(ok(await claim(room, ana, as('s_ana'), globs)).globs, globs);
});

test('a glob with a secret in it is not claimed, stored or repeated', async (t) => {
  const room = await newTeam(t);
  const secret = `${'gh'}p_${'aB3dE6gH9'.repeat(4)}`;
  const claimSecret = () => claim(room, room.ana, as('s_ana'), ['src/**', `lib/${secret}/**`]);
  const refusal = invalid('globs[1]', 'bad-format');
  await allRefused(room, [['a claim', claimSecret, refusal]]);
  assert.ok(!JSON.stringify([await claimSecret(), dump(room.raw())]).includes(secret));
});

test('the leases of one member have at most 8,192 characters', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  ok(await claim(room, ana, as('s_ana'), wide('a')));
  const { id } = ok(await claim(room, ana, as('s_ana2'), wide('b')));
  ok(await claim(room, ana, as(), wide('c')));
  ok(await claim(room, ana, as('s_ana'), wide('d'), { minutes: 480 }));
  await allRefused(room, [
    ['the same session', () => claim(room, ana, as('s_ana'), ['x']), tooLong],
    ['another session', () => claim(room, ana, as('s_ana2'), ['x']), tooLong],
    ['the person', () => claim(room, ana, as(), ['x']), tooLong],
  ]);
  // Nobody else is limited by this, and what is already theirs isn't either.
  ok(await claim(room, ben, as('s_ben'), wide('x')));
  const own: [string, Id, string[]][] = [
    ['renewed', 's_ana', wide('a')],
    ['taken over', 's_ana2', wide('c')],
    ['moved to a new lease', 's_ana', wide('d').slice(1)],
  ];
  for (const [name, session, globs] of own) {
    assert.deepEqual(ok(await claim(room, ana, as(session), globs)).globs, globs, name);
  }
  ok(await release(room, ana, id));
  ok(await claim(room, ana, as('s_ana'), wide('e')));
  refused(await claim(room, ana, as('s_ana'), ['x']), tooLong, 'full again');
  // Leases that are over don't count. The one of 8 hours still does.
  moveTo(room, 2 * HOUR);
  for (const name of ['f', 'g', 'h']) ok(await claim(room, ana, as('s_ana'), wide(name)));
  refused(await claim(room, ana, as('s_ana'), ['x']), tooLong, 'full once more');
});

test('one member has at most 200 leases, however short', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const tooMany = invalid('globs', 'too-many');
  for (let n = 1; n < 199; n += 1) addLease(room, ana, 's_ana', [`l_${n}`, n, `${n}`]);
  const kept = { state: 'pending', reservedFor: ana.id } as const;
  addLease(room, ben, 's_ben', ['l_kept', 199, 'kept', 'too'], kept);
  const { id } = ok(await claim(room, ana, as('s_ana'), ['last', 'one']));
  await allRefused(room, [
    ['the same session', () => claim(room, ana, as('s_ana'), ['x']), tooMany],
    ['another session', () => claim(room, ana, as('s_ana2'), ['x']), tooMany],
    ['the person', () => claim(room, ana, as(), ['x']), tooMany],
    ['a lease split in two', () => claim(room, ana, as('s_ana'), ['one']), tooMany],
  ]);
  // Nobody else is limited by this, and what adds no lease isn't either.
  ok(await claim(room, ben, as('s_ben'), ['x']));
  ok(await claim(room, ana, as('s_ana'), ['last', 'one']));
  ok(await claim(room, ana, as('s_ana'), ['kept', 'too']));
  ok(await claim(room, ana, as('s_ana'), ['1', '2']));
  ok(await claim(room, ana, as('s_ana'), ['y']));
  refused(await claim(room, ana, as('s_ana'), ['z']), tooMany, 'full again');
  ok(await release(room, ana, id));
  ok(await claim(room, ana, as('s_ana'), ['z']));
});

test('a conflict is reported before the limit of the member', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  for (const name of ['a', 'b', 'c', 'd']) ok(await claim(room, ana, as('s_ana'), wide(name)));
  ok(await claim(room, ben, as('s_ben'), ['src/**']));
  const params = { ...{ globs: ['src/**'], holderName: 'ben' }, holderClient: 'codex' as const };
  await allRefused(room, [
    [
      'taken',
      () => claim(room, ana, as('s_ana'), ['src/a.ts']),
      conflict({ params: { ...params, expiresAt: at(HOUR) } }),
    ],
    ['free', () => claim(room, ana, as('s_ana'), ['lib/a.ts']), tooLong],
  ]);
});

test('what is kept for a member counts for them, and not for who held it', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const kept = { state: 'pending', reservedFor: ben.id } as const;
  for (const [index, name] of ['a', 'b', 'c', 'd', 'e'].entries()) {
    addLease(room, ana, 's_ana', [`l_${name}`, index + 1, ...wide(name)], kept);
  }
  refused(await claim(room, ben, as('s_ben'), ['x']), tooLong);
  // More than the limit can be handed over, and he may still take it.
  assert.equal(ok(await claim(room, ben, as('s_ben'), wide('e'))).id, 'l_e');
  ok(await claim(room, ana, as('s_ana'), ['x']));
});

test('a person renews their own pending lease', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const first = ok(await claim(room, ana, as(), ['lib/**']));
  moveTo(room, MINUTE);
  const log = await added(room, async () => {
    const renewed = ok(await claim(room, ana, as(), ['lib/**']));
    assert.deepEqual(renewed, { ...first, expiresAt: at(31 * MINUTE) });
  });
  const data = facts({ ...first, expiresAt: at(31 * MINUTE) });
  assert.deepEqual(deeds(log), [[...byPerson(ana), 'lease.renewed', data]]);
});

// Giving back.

test('only its own member gives a lease back, from any session', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  const kept = { state: 'pending', reservedFor: ben.id } as const;
  addLease(room, ana, 's_ana', ['l_1', 1, 'a/**']);
  addLease(room, ana, 's_ana', ['l_2', 2, 'b/**']);
  addLease(room, ana, 's_ana', ['l_ben', 3, 'c/**'], kept);
  addLease(room, ana, 's_ana', ['l_over', 4, 'd/**'], { expiresAt: at(MINUTE) });
  moveTo(room, MINUTE);
  await allRefused(room, [
    ['another member', () => release(room, ben, 'l_1', as('s_ben')), noItem],
    ['the owner', () => release(room, owner, 'l_1'), noItem],
    ['kept for someone else now', () => release(room, ana, 'l_ben', as('s_ana')), noItem],
    ['unknown', () => release(room, ana, 'l_none'), noItem],
    ['over', () => release(room, ana, 'l_over', as('s_ana')), noItem],
  ]);
  refusedAs(await release(room, kim, 'l_1'), 'roleDenied');
  const held = await leasesOf(room, kim);
  assert.equal(held.length, 3);
  const cases: [Id, Person, Id | undefined][] = [
    ['l_1', ana, 's_ana2'],
    ['l_2', ana, undefined],
    ['l_ben', ben, 's_ben'],
  ];
  for (const [id, person, session] of cases) {
    const lease = held.find((each) => each.id === id) ?? assert.fail(id);
    const log = await added(room, async () =>
      assert.deepEqual(ok(await release(room, person, id, as(session))), {}),
    );
    const who = session === undefined ? byPerson(person) : by(session, person);
    // The first change also ends the one that is over.
    const own = deeds(log).filter(([, , , kind]) => kind !== 'lease.expired');
    assert.deepEqual(own, [[...who, 'lease.released', facts(lease)]]);
    refused(await release(room, person, id, as(session)), noItem, 'again');
  }
  assert.deepEqual(await leasesOf(room, kim), []);
  // A fence never comes back.
  assert.equal(ok(await claim(room, ana, as('s_ana'), ['a/**'])).fence, 5);
});

// Breaking.

test('an owner or operator breaks a lease, and an approval nobody needs is ignored', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  const olga = await joined(room, 'olga', 'operator');
  addLease(room, ana, 's_ana', ['l_1', 1, 'a/**']);
  addLease(room, ana, 's_ana', ['l_2', 2, 'b/**'], { state: 'pending', reservedFor: ana.id });
  addLease(room, ana, 's_ana', ['l_over', 3, 'c/**'], { expiresAt: at(MINUTE) });
  addApprovals(room, approval('p_1', owner, { actionClass: 'lease-break', leaseId: 'l_2' }));
  moveTo(room, MINUTE);
  const needs = ['owner', 'operator'] as const;
  const role: Failure = {
    code: 'roleDenied',
    params: { reason: 'role', role: 'contributor', needs: [...needs] },
  };
  await allRefused(room, [
    ['a contributor', () => breakLease(room, ana, 'l_1'), role],
    ['an agent', () => breakLease(room, owner, 'l_1', undefined, as('s_sam')), personOnly],
    ['unknown', () => breakLease(room, owner, 'l_none'), noItem],
    ['over', () => breakLease(room, owner, 'l_over'), noItem],
  ]);
  const held = await leasesOf(room, ana);
  assert.equal(held.length, 2);
  for (const [index, [person, given]] of (
    [
      [olga, 'p_none'],
      [owner, 'p_1'],
    ] as const
  ).entries()) {
    const lease = held[index] ?? assert.fail();
    const log = await added(room, async () =>
      assert.deepEqual(ok(await breakLease(room, person, lease.id, given)), {}),
    );
    const own = deeds(log).filter(([, , , kind]) => kind !== 'lease.expired');
    const data = { ...facts(lease), approvalId: null };
    assert.deepEqual(own, [[...byPerson(person), 'lease.broken', data]]);
  }
  assert.deepEqual(fate(room, 'p_1'), ['approved', null]);
  assert.deepEqual(await leasesOf(room, ana), []);
});

test('a break uses up the approval for exactly this lease', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  const olga = await joined(room, 'olga', 'operator');
  setRule(room, 'lease-break', { requiredFor: ['operator'] });
  addLease(room, ana, 's_ana', ['l_1', 1, 'a/**']);
  addLease(room, ana, 's_ana', ['l_2', 2, 'b/**']);
  addLease(room, ana, 's_ana', ['l_3', 3, 'c/**']);
  const of = (leaseId: Id) => ({ actionClass: 'lease-break', leaseId }) as const;
  const required = (previous: 'none' | 'denied'): Failure => ({
    code: 'approvalRequired',
    params: {
      ...{ actionClass: 'lease-break', approvers: ['owner', 'operator'] },
      ...{ previous, callId: null },
    },
  });
  const pending: Failure = {
    code: 'approvalPending',
    params: {
      ...{ approvalId: 'p_3', actionClass: 'lease-break', approvers: ['owner', 'operator'] },
      expiresAt: at(24 * HOUR),
    },
  };
  addApprovals(
    room,
    approval('p_1', olga, of('l_1')),
    approval('p_sam', owner, of('l_2')),
    approval('p_3', olga, of('l_3'), { state: 'pending' }),
  );
  await allRefused(room, [
    ['the lease comes first', () => breakLease(room, olga, 'l_none', 'p_1'), noItem],
    ['none', () => breakLease(room, olga, 'l_2'), required('none')],
    ['for another lease', () => breakLease(room, olga, 'l_2', 'p_1'), required('none')],
    ['of someone else', () => breakLease(room, olga, 'l_2', 'p_sam'), required('none')],
    ['waiting', () => breakLease(room, olga, 'l_3', 'p_3'), pending],
    ['another, while waiting', () => breakLease(room, olga, 'l_3', 'p_1'), pending],
  ]);
  const before = dump(room.raw());
  for (const wrong of ['p_sam', 'p_none']) {
    refusedAs(await breakLease(room, olga, 'l_1', wrong), 'approvalRequired', wrong);
  }
  assert.deepEqual(dump(room.raw()), before);

  const [lease = assert.fail()] = await leasesOf(room, ana);
  const log = await added(room, async () => ok(await breakLease(room, olga, 'l_1', 'p_1')));
  assert.deepEqual(deeds(log), [
    [...byPerson(olga), 'approval.used', { approvalId: 'p_1' }],
    [...byPerson(olga), 'lease.broken', { ...facts(lease), approvalId: 'p_1' }],
  ]);
  assert.deepEqual(fate(room, 'p_1'), ['used', 'l_1']);
  refused(await breakLease(room, olga, 'l_1', 'p_1'), noItem);
  // The owner needs none.
  ok(await breakLease(room, owner, 'l_2', 'p_sam'));
  assert.deepEqual(fate(room, 'p_sam'), ['approved', null]);
});

test('a break that names no approval uses the approved one', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const olga = await joined(room, 'olga', 'operator');
  setRule(room, 'lease-break', { requiredFor: ['operator'] });
  addLease(room, ana, 's_ana', ['l_1', 1, 'a/**']);
  addApprovals(room, approval('p_1', olga, { actionClass: 'lease-break', leaseId: 'l_1' }));
  const log = await added(room, async () => ok(await breakLease(room, olga, 'l_1')));
  assert.deepEqual(
    log.map(({ kind, data }) => [kind, 'approvalId' in data && data.approvalId]),
    [
      ['approval.used', 'p_1'],
      ['lease.broken', 'p_1'],
    ],
  );
  assert.deepEqual(fate(room, 'p_1'), ['used', 'l_1']);
});

// Everyone sees them, and one wins.

test('everyone sees the leases of a private session and their events', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim } = room;
  const lease = ok(await claim(room, ana, as('s_quiet'), ['a/**']));
  for (const reader of [kim, ben]) {
    assert.deepEqual(await leasesOf(room, reader), [lease]);
    const { items } = ok(await call(room, 'GET /v1/events', { token: reader.token }));
    const [last] = deeds(items.slice(-1));
    assert.deepEqual(last, [...by('s_quiet', ana, 'shared'), 'lease.granted', facts(lease)]);
  }
});

test('of two who claim one path at once, one wins', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  for (let round = 1; round <= 5; round += 1) {
    const body = { globs: [`src/${round}/**`] };
    const path = '/v1/leases';
    const answers = await atOnce([
      { room, path, body, token: ana.token, headers: as('s_ana') },
      { room, path, body, token: ben.token, headers: as('s_ben') },
    ]);
    assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
    const lost = answers.find(({ status }) => status === 409) ?? assert.fail();
    refusedAs(lost, 'leaseConflict');
    assert.equal((await leasesOf(room, ana)).length, round);
  }
  assert.equal(events(room).filter(({ kind }) => kind === 'lease.granted').length, 5);
});
