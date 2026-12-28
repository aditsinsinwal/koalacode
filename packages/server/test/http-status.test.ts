/** KC-114. GET /v1/status: what each member sees of the room (D-114). */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Id, StatusResponse } from '@koalacode/core';

import {
  addApprovals,
  addLease,
  allowed,
  approval,
  as,
  ask,
  DELETE,
  decide,
  deletion,
  edit,
  leasesOf,
  MIDNIGHT,
  moveTo,
  newTeam,
  setRule,
  settle,
  unresolved,
} from './decide-helpers.ts';
import { at, dump, SETTINGS } from './helpers.ts';
import {
  call,
  HOUR,
  invited,
  newRoom,
  ok,
  type Person,
  type Room,
  refused,
} from './http-helpers.ts';

const status = async (room: Room, { token }: Person, headers = as()): Promise<StatusResponse> =>
  ok(await call(room, 'GET /v1/status', { token, headers }));
/** The ids of the approvals that a member sees, sorted, because their order is left open. */
const waiting = async (room: Room, person: Person, headers = as()): Promise<Id[]> =>
  (await status(room, person, headers)).approvals.map(({ id }) => id).sort();

test('the status of a new room has every field', async (t) => {
  const room = await newRoom(t);
  const me = { id: room.owner.id, name: 'sam', role: 'owner' } as const;
  const { room: identity, ...rest } = await status(room, room.owner);
  const stored = room.store().read((tx) => tx.room());
  assert.deepEqual(identity, { id: stored?.id, name: 'Billabong' });
  assert.deepEqual(rest, {
    me,
    members: [me],
    leases: [],
    approvals: [],
    unreadNudges: 0,
    openHandoffs: 0,
    usage: {
      caps: { toolCallsPerDay: null, approvalsPerDay: null },
      toolCallsToday: 0,
      approvalsToday: 0,
      resetsAt: at(MIDNIGHT),
    },
    failMode: SETTINGS.failMode,
    retention: SETTINGS.retention,
  });
  room.store().write((tx) => {
    const retention = { events: { keep: 'until-deleted' }, content: { keep: 'until-deleted' } };
    tx.saveSettings({ ...SETTINGS, failMode: 'closed', retention } as typeof SETTINGS);
  });
  const later = await status(room, room.owner);
  assert.equal(later.failMode, 'closed');
  assert.deepEqual(later.retention.events, { keep: 'until-deleted' });
});

test('every role sees the members and every lease that is not over', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  addLease(room, ana, 's_quiet', ['l_1', 1, 'a/**']);
  addLease(room, ben, 's_ben', ['l_2', 2, 'b/**'], { state: 'pending', reservedFor: ben.id });
  addLease(room, ana, 's_ana', ['l_over', 3, 'c/**'], { expiresAt: at(60) });
  moveTo(room, 60);
  const leases = await leasesOf(room, kim);
  assert.deepEqual(
    leases.map(({ id }) => id),
    ['l_1', 'l_2'],
  );
  const before = dump(room.raw());
  const members = [
    { id: owner.id, name: 'sam', role: 'owner' },
    { id: ana.id, name: 'ana', role: 'contributor' },
    { id: ben.id, name: 'ben', role: 'contributor' },
    { id: kim.id, name: 'kim', role: 'viewer' },
  ] as const;
  for (const [index, person] of [owner, ana, ben, kim].entries()) {
    const seen = await status(room, person);
    assert.deepEqual(seen.me, members[index]);
    assert.deepEqual(seen.members, members);
    assert.deepEqual(
      seen.leases.toSorted((a, b) => a.fence - b.fence),
      leases,
    );
  }
  assert.deepEqual(dump(room.raw()), before, 'reading changes nothing');
  const { token } = ana;
  const over = await call(room, 'GET /v1/status', { token, headers: as('s_over') });
  refused(over, unresolved('session-ended'));
});

test('a member who has not joined yet is not listed', async (t) => {
  const room = await newRoom(t);
  await invited(room, 'zoe');
  const { members } = await status(room, room.owner);
  assert.deepEqual(
    members.map(({ name }) => name),
    ['sam'],
  );
});

test('the approvals are the pending ones that a member asked for or may decide', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  const pending = { state: 'pending' } as const;
  const change = { actionClass: 'role-change', memberId: kim.id, role: 'operator' } as const;
  addApprovals(
    room,
    approval('p_ana', ana, deletion(), { ...pending, requestedBy: 'agent:codex:s_ana' }),
    approval('p_ben', ben, deletion(), pending),
    approval('p_kim', kim, deletion(), pending),
    approval('p_edit', ana, edit('.github/a.yml'), pending),
    approval('p_role', owner, change, pending),
    approval('p_over', ana, deletion(), { ...pending, expiresAt: at(60) }),
    approval('p_done', ana, deletion(['a']), { decidedBy: `human:${ben.id}`, decidedAt: at(0) }),
    approval('p_no', ana, deletion(['b']), { state: 'denied' }),
  );
  assert.ok((await waiting(room, ana)).includes('p_over'));
  moveTo(room, 60);
  const open = await status(room, owner);
  assert.deepEqual(
    open.approvals.find(({ id }) => id === 'p_ana'),
    approval('p_ana', ana, deletion(), { ...pending, requestedBy: 'agent:codex:s_ana' }),
  );
  const cases: [string, Person, Id[]][] = [
    ['owner', owner, ['p_ana', 'p_ben', 'p_edit', 'p_kim', 'p_role']],
    // Contributors may not decide about a protected path or a role.
    ['ana', ana, ['p_ana', 'p_ben', 'p_edit', 'p_kim']],
    ['ben', ben, ['p_ana', 'p_ben', 'p_kim']],
    // A viewer never decides.
    ['kim', kim, ['p_kim']],
  ];
  for (const [name, person, expected] of cases) {
    assert.deepEqual(await waiting(room, person), expected, name);
  }
  // It is about the member, although only a person can decide.
  assert.deepEqual(await waiting(room, ana, as('s_ana2')), cases[1]?.[2], 'from a session');
  assert.deepEqual(await waiting(room, owner, as('s_sam')), cases[0]?.[2], 'from a session');

  setRule(room, 'destructive', { approvers: ['owner', 'viewer'] });
  assert.deepEqual(await waiting(room, ben), ['p_ben']);
  assert.deepEqual(await waiting(room, kim), ['p_kim'], 'a viewer, whatever the policy says');
  ok(await settle(room, owner, 'p_ben', 'denied'));
  assert.deepEqual(await waiting(room, ben), []);
});

test("the usage is the member's own, of today", async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  room.store().write((tx) => {
    const caps = { toolCallsPerDay: 9, approvalsPerDay: 5 };
    tx.saveMember({ ...(tx.member(ana.id) ?? assert.fail()), caps });
  });
  allowed(await decide(room, ana, { callId: 'c_1' }, as('s_ana')));
  allowed(await decide(room, ana, { callId: 'c_1' }, as('s_ana')));
  ok(await decide(room, ana, { ...DELETE, callId: 'c_2' }, as('s_ana2')));
  const { id } = ok(await ask(room, ana, { callId: 'c_2' }, as('s_ana2')));
  allowed(await decide(room, ben, { callId: 'c_3' }));
  const caps = { toolCallsPerDay: 9, approvalsPerDay: 5 };
  const today = { caps, toolCallsToday: 2, approvalsToday: 1, resetsAt: at(MIDNIGHT) };
  assert.deepEqual((await status(room, ana)).usage, today);
  assert.deepEqual((await status(room, ana, as('s_ana'))).usage, today);
  ok(await settle(room, ben, id));
  moveTo(room, MIDNIGHT - 0.001);
  assert.deepEqual((await status(room, ana)).usage, today, 'a decided approval still counts');
  assert.equal((await status(room, ben)).usage.toolCallsToday, 1);
  moveTo(room, MIDNIGHT);
  assert.deepEqual((await status(room, ana)).usage, {
    ...{ caps, toolCallsToday: 0, approvalsToday: 0 },
    resetsAt: at(MIDNIGHT + 24 * HOUR),
  });
});
