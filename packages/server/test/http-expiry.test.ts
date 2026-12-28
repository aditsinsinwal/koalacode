/** KC-112. What ran out ends first, in the transaction of the next change (D-112, 1 and 2). */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { RequestOf } from '@koalacode/core';

import {
  addApprovals,
  added,
  addLease,
  allowed,
  approval,
  as,
  DELETE,
  decide,
  deletion,
  denied,
  edit,
  fate,
  kinds,
  moveTo,
  newTeam,
  noApproval,
  report,
  send,
  type Team,
  told,
  unresolved,
} from './decide-helpers.ts';
import { at, dump } from './helpers.ts';
import {
  badToken,
  call,
  events,
  invalid,
  invite,
  join_,
  ok,
  refused,
  revoke,
  secret,
} from './http-helpers.ts';

/** Leases and approvals that end at second 60, and some that don't. */
function fill(room: Team): void {
  const { ana, ben, owner } = room;
  const ends = { expiresAt: at(60) };
  addLease(room, ana, 's_ana', ['l_z', 1, 'src/z/**', 'docs/z.md'], ends);
  addLease(room, owner, 's_sam', ['l_later', 2, 'later/**'], { expiresAt: at(61) });
  addLease(room, ben, 's_ben', ['l_a', 3, 'src/a/**'], { expiresAt: at(50) });
  const kept = { state: 'pending', reservedFor: ana.id } as const;
  addLease(room, ana, 's_ana', ['l_m', 4, 'src/m/**'], { ...ends, ...kept });
  addApprovals(
    room,
    approval('p_b', ana, deletion(), { ...ends, requestedAt: at(-1) }),
    approval('p_a', ben, deletion(), { ...ends, requestedAt: at(-1), state: 'pending' }),
    approval('p_c', owner, edit('yarn.lock'), { ...ends, requestedAt: at(-2) }),
    approval('p_denied', ana, deletion(), { ...ends, state: 'denied' }),
    approval('p_later', ana, edit('yarn.lock'), { expiresAt: at(61) }),
    approval('p_used', ana, edit('b/yarn.lock'), ends),
  );
  room.store().write((tx) => {
    const { approval: used } =
      tx.approvals().find((each) => each.approval.id === 'p_used') ?? assert.fail();
    tx.saveApproval({ ...used, state: 'used' }, 'call_0');
  });
}

/** The events that end them. By fence for the leases, then by request and id. */
function endings({ ana, ben, owner }: Team, seconds = 60) {
  const by = (id: string, kind: string, data: object) => ({
    actor_id: 'system',
    on_behalf_of: `human:${id}`,
    causation_id: null,
    correlation_id: 'unknown',
    client: 'server',
    model: 'unknown',
    channel: 'shared',
    ts: at(seconds),
    kind,
    data,
  });
  const lease = (leaseId: string, fence: number, globs: string[], expiresAt = at(60)) => ({
    leaseId,
    globs,
    fence,
    expiresAt,
  });
  return [
    by(ana.id, 'lease.expired', lease('l_z', 1, ['src/z/**', 'docs/z.md'])),
    by(ben.id, 'lease.expired', lease('l_a', 3, ['src/a/**'], at(50))),
    by(ana.id, 'lease.expired', lease('l_m', 4, ['src/m/**'])),
    by(owner.id, 'approval.expired', { approvalId: 'p_c' }),
    by(ben.id, 'approval.expired', { approvalId: 'p_a' }),
    by(ana.id, 'approval.expired', { approvalId: 'p_b' }),
  ];
}

function isSwept(room: Team): void {
  const { leases, lastFence } = room.store().read((tx) => tx.leaseTable());
  assert.deepEqual([leases.map(({ id }) => id), lastFence], [['l_later'], 4]);
  const states = ['p_a', 'p_b', 'p_c', 'p_denied', 'p_later', 'p_used'].map((id) => fate(room, id));
  const over = ['expired', null];
  const rest = [
    ['denied', null],
    ['approved', null],
    ['used', 'call_0'],
  ];
  assert.deepEqual(states, [over, over, over, ...rest]);
}

const about = { 'Koala-Correlation': 'c_1', 'Koala-Model': 'some-model' };
const newMember = (room: Team, name: string) => {
  const body: RequestOf<'POST /v1/members'> = { name, role: 'viewer' };
  return call(room, 'POST /v1/members', { token: room.owner.token, body, headers: about });
};

/** Every endpoint that changes something so far, and what it records itself. */
const CHANGES: [string, string[], (room: Team, code: string) => Promise<unknown>][] = [
  [
    'decide',
    ['tool.decided'],
    async (room) => allowed(await decide(room, room.ana, {}, { ...as('s_ana'), ...about })),
  ],
  [
    'events',
    ['turn.ended'],
    async (room) => ok(await send(room, room.ana, 's_quiet', report('ce_1', { model: 'm' }))),
  ],
  ['members', ['member.invited'], async (room) => ok(await newMember(room, 'lou'))],
  ['invites', ['member.invited'], (room) => invite(room, room.ben.id)],
  ['join', ['member.joined'], async (room, code) => ok(await join_(room, code, about))],
  [
    'start',
    ['session.started'],
    async (room) => {
      const body = { sessionId: 's_new', client: 'codex', model: 'unknown' } as const;
      const { token } = room.ana;
      const nowhere = { worktree: null, branch: null };
      ok(await call(room, 'POST /v1/sessions', { token, body: { ...body, ...nowhere } }));
    },
  ],
  [
    'spawn',
    ['subagent.started'],
    async (room) => {
      const body = { subagentId: 'a_new', parentSubagentId: null };
      const sent = { token: room.ana.token, id: 's_ana', body };
      ok(await call(room, 'POST /v1/sessions/{id}/subagents', sent));
    },
  ],
  [
    'end',
    ['session.ended'],
    async (room) => {
      const sent = { token: room.ana.token, id: 's_ana', body: { leases: 'pending' } } as const;
      assert.deepEqual(ok(await call(room, 'POST /v1/sessions/{id}/end', sent)), { leases: [] });
    },
  ],
  // A lease that ran out is not given back. Ana has three open sessions.
  [
    'revoke',
    ['session.ended', 'session.ended', 'session.ended', 'member.revoked'],
    async (room) => ok(await revoke(room, room.ana.id)),
  ],
];
for (const [name, own, change] of CHANGES) {
  test(`${name} first ends what ran out, exactly on time and once`, async (t) => {
    const room = await newTeam(t);
    const code = await invite(room, room.kim.id);
    fill(room);
    moveTo(room, 49.999);
    assert.deepEqual(kinds(await added(room, () => decide(room, room.ben))), ['tool.decided']);
    moveTo(room, 60);
    const recorded = await added(room, () => change(room, code));
    assert.deepEqual(recorded.slice(0, 6).map(told), endings(room));
    assert.deepEqual(kinds(recorded.slice(6)), own);
    isSwept(room);
    assert.deepEqual(kinds(await added(room, () => decide(room, room.ben))), ['tool.decided']);
  });
}

test('the leases and approvals of a revoked member end too', async (t) => {
  const room = await newTeam(t);
  fill(room);
  room.store().write((tx) => tx.revokeAccess(room.ana.id));
  moveTo(room, 60);
  const recorded = await added(room, () => decide(room, room.ben));
  assert.deepEqual(recorded.slice(0, 6).map(told), endings(room));
  isSwept(room);
});

test('a refused request undoes it, and the next one does it again', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  fill(room);
  moveTo(room, 60);
  const before = dump(room.raw());
  refused(await newMember(room, 'ben'), invalid('name', 'name-taken'));
  refused(await join_(room, secret('inv')), badToken('invite-invalid'));
  refused(await revoke(room, owner.id), invalid(null, 'last-owner'));
  const batch = [report('ce_1'), report('ce_2', { subagentId: 'a_none' })];
  refused(await send(room, ana, 's_ana', ...batch), unresolved('unknown-subagent'));
  assert.deepEqual(dump(room.raw()), before);

  moveTo(room, 60.5);
  const recorded = await added(room, async () => ok(await newMember(room, 'lou')));
  assert.deepEqual(recorded.slice(0, 6).map(told), endings(room, 60.5));
  isSwept(room);
});

test('a read ends nothing', async (t) => {
  const room = await newTeam(t);
  fill(room);
  moveTo(room, 60);
  const before = dump(room.raw());
  const { items } = ok(await call(room, 'GET /v1/events', { token: room.ana.token }));
  assert.deepEqual(items, events(room));
  assert.deepEqual(dump(room.raw()), before);
});

test('decide no longer counts a lease or an approval at its last moment', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const ends = { expiresAt: at(60) };
  addLease(room, ana, 's_ana', ['l_1', 1, 'src/**'], ends);
  addApprovals(room, approval('p_1', ana, deletion(), ends));
  const leases = [{ leaseId: 'l_1', fence: 1 }];
  const edits = { action: 'write', leases } as const;
  moveTo(room, 59.999);
  const last = await added(room, async () =>
    allowed(await decide(room, ana, edits, as('s_ana')), null, [{ id: 'l_1', ...ends }]),
  );
  assert.deepEqual(kinds(last), ['tool.decided']);
  moveTo(room, 60);
  const over = await added(room, async () =>
    denied(await decide(room, ana, DELETE), noApproval('expired')),
  );
  // A denial is an answer, not a refused request, so it undoes nothing.
  assert.deepEqual(kinds(over), ['lease.expired', 'approval.expired', 'tool.decided']);
  const params = { leaseId: 'l_1', presented: 1 };
  denied(await decide(room, ana, edits, as('s_ana')), { code: 'staleFence', params });
});
