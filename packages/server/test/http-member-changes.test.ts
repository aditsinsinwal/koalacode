/** KC-126. Reading and changing members over HTTP: who may, what is refused, and what a change does (D-117). */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type Approval,
  type Failure,
  type Id,
  type Lease,
  type Member,
  parseRequest,
  type RequestOf,
  type Role,
  type SaltedHash,
} from '@koalacode/core';

import {
  act,
  addApprovals,
  added,
  addLease,
  allowed,
  allRefused,
  approval,
  as,
  ask,
  capReached,
  claim,
  DELETE,
  decide,
  deeds,
  denied,
  did,
  EDITORS,
  edit,
  fate,
  forgotten,
  handOff,
  hash,
  kinds,
  MIDNIGHT,
  moveTo,
  newTeam,
  setRule,
  settle,
  type Team,
} from './decide-helpers.ts';
import { at, dump } from './helpers.ts';
import {
  atOnce,
  call,
  failureOf,
  HOUR,
  invalid,
  invited,
  join_,
  joined,
  newRoom,
  noItem,
  ok,
  type Person,
  type Room,
  refused,
  refusedAs,
  revoke,
} from './http-helpers.ts';

type Change = RequestOf<'PATCH /v1/members/{id}'>;

const CI = '.github/ci.yml';
const CAPS = { toolCallsPerDay: 7, approvalsPerDay: 3 };
const lastOwner = invalid('role', 'last-owner');
const nameTaken = invalid('name', 'name-taken');
const personOnly: Failure = { code: 'roleDenied', params: { reason: 'person-only' } };
const byRole = (role: Role, ...needs: Role[]): Failure => ({
  code: 'roleDenied',
  params: { reason: 'role', role, needs },
});

const change = (room: Room, by: Person, id: Id, body: Change, headers = as()) =>
  act(room, by, 'PATCH /v1/members/{id}', { id, body, headers });
const stored = (room: Room, id: Id): Member =>
  room.store().read((tx) => tx.member(id)) ?? assert.fail(id);
const byPerson = ({ id }: Pick<Person, 'id'>) => [`human:${id}`, `human:${id}`, 'shared'];

/** Changes a member and checks the answer against the store. Returns the events. */
async function changes(room: Room, id: Id, body: Change, expected: Partial<Member>) {
  const before = stored(room, id);
  return added(room, async () => {
    const answer = ok(await change(room, room.owner, id, body));
    assert.deepEqual(answer, { ...before, ...expected });
    assert.deepEqual(stored(room, id), answer);
  });
}

const roleChange = (memberId: Id, role: Role) =>
  ({ actionClass: 'role-change', memberId, role }) as const;
const needsApproval = (previous: 'none' | 'denied' | 'expired' | 'used'): Failure => ({
  code: 'approvalRequired',
  params: { actionClass: 'role-change', approvers: ['owner'], previous, callId: null },
});
const waiting = (approvalId: Id, expiresAt = at(24 * HOUR)): Failure => ({
  code: 'approvalPending',
  params: { approvalId, actionClass: 'role-change', approvers: ['owner'], expiresAt },
});

// Who may.

test('only an owner outside a session reads and changes members', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  const olga = await joined(room, 'olga', 'operator');
  room.store().write((tx) => {
    tx.addSession({ sessionId: 's_olga', client: 'codex', memberId: olga.id, ended: false });
  });
  const { id: invitee } = await invited(room, 'lee');
  const { items } = await did(room, owner, 'GET /v1/members');
  const listed = new Map(items.map((member) => [member.id, member]));
  assert.equal(listed.size, items.length);
  for (const id of [owner.id, ana.id, ben.id, kim.id, olga.id, invitee]) {
    assert.deepEqual(listed.get(id), stored(room, id));
  }
  ok(await change(room, owner, ben.id, { caps: CAPS }));

  const callers: [string, Person, Id | undefined, Failure][] = [
    ['operator', olga, undefined, byRole('operator', 'owner')],
    ['contributor', ana, undefined, byRole('contributor', 'owner')],
    ['viewer', kim, undefined, byRole('viewer', 'owner')],
    ['agent of an owner', owner, 's_sam', personOnly],
    ['agent of an operator', olga, 's_olga', personOnly],
    ['agent of a contributor', ana, 's_ana', personOnly],
    ['agent of a viewer', kim, 's_kim', personOnly],
  ];
  for (const [name, person, session, failure] of callers) {
    const headers = as(session);
    await allRefused(room, [
      [`${name} reads`, () => act(room, person, 'GET /v1/members', { headers }), failure],
      [name, () => change(room, person, person.id, { caps: CAPS }, headers), failure],
    ]);
  }
});

test('the list has forgotten members too, under the name that replaced theirs', async (t) => {
  const room = await newRoom(t);
  const { id } = await forgotten(room);
  room.store().write((tx) => {
    tx.saveMember({ ...(tx.member(id) ?? assert.fail(id)), name: 'forgotten-1' });
  });
  const { items } = await did(room, room.owner, 'GET /v1/members');
  assert.deepEqual(
    items.map(({ name, state }) => [name, state]),
    [
      ['sam', 'active'],
      ['forgotten-1', 'forgotten'],
    ],
  );
});

// What a change is.

test('a change is answered, stored and recorded without its values', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  const who = byPerson(owner);
  const memberId = ana.id;
  const named = await changes(room, memberId, { name: 'anna' }, { name: 'anna' });
  assert.deepEqual(deeds(named), [[...who, 'member.changed', { memberId, changed: ['name'] }]]);
  // The name is sent again, so only the caps differ.
  const capped = await changes(room, memberId, { name: 'anna', caps: CAPS }, { caps: CAPS });
  assert.deepEqual(deeds(capped), [[...who, 'member.changed', { memberId, changed: ['caps'] }]]);
  const promoted = await changes(room, memberId, { role: 'operator' }, { role: 'operator' });
  const data = { memberId, from: 'contributor', to: 'operator', approvalId: null };
  assert.deepEqual(deeds(promoted), [[...who, 'member.role-changed', data]]);

  const all = {
    name: 'ana',
    role: 'contributor',
    caps: { ...CAPS, approvalsPerDay: null },
  } as const;
  const log = await changes(room, memberId, all, all);
  assert.deepEqual(kinds(log).sort(), ['member.changed', 'member.role-changed']);
  const changed = log.flatMap(({ data }) => ('changed' in data ? data.changed : []));
  assert.deepEqual([...changed].sort(), ['caps', 'name']);
});

test('what is already so needs no approval, uses none up and records nothing', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  setRule(room, 'role-change', { requiredFor: ['owner'] });
  addApprovals(room, approval('p_1', owner, roleChange(ana.id, 'contributor')));
  ok(await change(room, owner, ana.id, { caps: CAPS }));
  const same: [Id, Change][] = [
    [ana.id, {}],
    [ana.id, { name: 'ana', role: 'contributor', caps: { ...CAPS } }],
    [ana.id, { role: 'contributor', approvalId: 'p_1' }],
    [ana.id, { role: 'contributor', approvalId: 'p_none' }],
    // Not giving up anything, although no other owner is there.
    [owner.id, { name: 'sam', role: 'owner' }],
  ];
  const before = dump(room.raw());
  for (const [id, body] of same) {
    assert.deepEqual(await changes(room, id, body, {}), [], JSON.stringify(body));
  }
  assert.deepEqual(dump(room.raw()), before);
  // Nor does a change of something else use it up.
  const log = await changes(room, ana.id, { name: 'anna', approvalId: 'p_1' }, { name: 'anna' });
  assert.deepEqual(kinds(log), ['member.changed']);
  assert.deepEqual(fate(room, 'p_1'), ['approved', null]);
});

test('a refused change leaves everything as it was, and says the first thing that is wrong', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  const lee = await invited(room, 'lee');
  const gone = await forgotten(room);
  setRule(room, 'role-change', { requiredFor: ['owner'] });
  const tries = (id: Id, body: Change) => () => change(room, owner, id, { caps: CAPS, ...body });
  await allRefused(room, [
    ['unknown', tries('m_none', { name: 'ben' }), noItem],
    ['forgotten', tries(gone.id, { name: 'ben' }), noItem],
    ['a name in use', tries(ana.id, { name: 'ben' }), nameTaken],
    ['the name of someone invited', tries(ana.id, { name: 'lee' }), nameTaken],
    ['of someone invited, to a name in use', tries(lee.id, { name: 'ana' }), nameTaken],
    ['the name before the last owner', tries(owner.id, { name: 'ben', role: 'viewer' }), nameTaken],
    ['the last owner before the approval', tries(owner.id, { role: 'viewer' }), lastOwner],
    ['no approval', tries(ana.id, { name: 'anna', role: 'viewer' }), needsApproval('none')],
  ]);
  const malformed = [
    { name: 'Ana' },
    { name: '' },
    { role: 'admin' },
    { caps: { toolCallsPerDay: 1 } },
    { caps: { toolCallsPerDay: -1, approvalsPerDay: null } },
    { state: 'active' },
    { name: null },
    [],
  ];
  for (const body of malformed) {
    const failure = failureOf(parseRequest('PATCH /v1/members/{id}', body));
    const hint = JSON.stringify(body);
    await allRefused(room, [[hint, () => change(room, owner, ana.id, body as never), failure]]);
  }
});

test('someone invited can be changed before they join', async (t) => {
  const room = await newRoom(t);
  const { id, code } = await invited(room, 'lee', 'viewer');
  const body = { name: 'leo', role: 'operator', caps: CAPS } as const;
  const log = await changes(room, id, body, body);
  assert.deepEqual(kinds(log).sort(), ['member.changed', 'member.role-changed']);
  assert.equal(stored(room, id).state, 'invited');
  assert.deepEqual(ok(await join_(room, code)).member, { id, name: 'leo', role: 'operator' });
});

// Owners.

test('an owner gives up the role only while another owner can still get in', async (t) => {
  const room = await newRoom(t);
  const { owner } = room;
  const stays = (hint: string) =>
    allRefused(room, [
      [hint, () => change(room, owner, owner.id, { role: 'operator', caps: CAPS }), lastOwner],
    ]);
  await stays('alone');
  await joined(room, 'olga', 'operator');
  await stays('with an operator');
  await invited(room, 'zoe', 'owner');
  await stays('with an owner who has not joined');
  const max = await joined(room, 'max', 'owner');
  ok(await revoke(room, max.id));
  await stays('with a revoked owner');
  const ana = await joined(room, 'ana', 'owner');
  const expire = (when: string) =>
    room.raw().prepare('update tokens set expires_at = ? where member_id = ?').run(when, ana.id);
  expire(at(-1));
  await stays('with an owner whose token has expired');
  expire(at(60));

  const log = await changes(room, owner.id, { role: 'operator' }, { role: 'operator' });
  const data = { memberId: owner.id, from: 'owner', to: 'operator', approvalId: null };
  assert.deepEqual(deeds(log), [[...byPerson(owner), 'member.role-changed', data]]);
  refused(await act(room, owner, 'GET /v1/members'), byRole('operator', 'owner'));
  refused(await change(room, ana, ana.id, { role: 'viewer' }), lastOwner, 'now she is the last');
});

test('of two owners who step down at the same moment, one stays', async (t) => {
  const room = await newRoom(t);
  const ana = await joined(room, 'ana', 'owner');
  const answers = await atOnce(
    [room.owner, ana].map(({ id, token }) => ({
      ...{ method: 'PATCH', room, path: `/v1/members/${id}`, token },
      body: { role: 'viewer' },
    })),
  );
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 400]);
  refused(answers.find(({ status }) => status === 400) ?? assert.fail(), lastOwner);
  const roles = [room.owner, ana].map(({ id }) => stored(room, id).role);
  assert.deepEqual(roles.sort(), ['owner', 'viewer']);
});

// Approvals of a role change.

test('a role change without its own approval is refused', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  const max = await joined(room, 'max', 'owner');
  setRule(room, 'role-change', { requiredFor: ['owner'] });
  addLease(room, ana, 's_ana', ['l_1', 1, 'a/**']);
  const of = (id: Id, member: Person, role: Role, over: Partial<Approval> = {}) =>
    approval(id, owner, roleChange(member.id, role), over);
  addApprovals(
    room,
    of('p_ana', ana, 'operator'),
    of('p_role', ben, 'viewer'),
    approval('p_class', owner, { actionClass: 'lease-break', leaseId: 'l_1' }),
    approval('p_max', max, roleChange(ben.id, 'operator')),
    of('p_denied', ana, 'viewer', { state: 'denied' }),
    of('p_over', kim, 'operator', { expiresAt: at(60) }),
    of('p_wait', kim, 'contributor', { state: 'pending' }),
  );
  moveTo(room, 60);
  const tries = ({ id }: Person, role: Role, approvalId?: Id) => {
    const body = { role, caps: CAPS, ...(approvalId === undefined ? {} : { approvalId }) };
    return () => change(room, owner, id, body);
  };
  await allRefused(room, [
    ['none', tries(ben, 'operator'), needsApproval('none')],
    ['unknown', tries(ben, 'operator', 'p_none'), needsApproval('none')],
    ['for another member', tries(ben, 'operator', 'p_ana'), needsApproval('none')],
    ['for another role', tries(ben, 'operator', 'p_role'), needsApproval('none')],
    ['for a lease', tries(ben, 'operator', 'p_class'), needsApproval('none')],
    ['of another owner', tries(ben, 'operator', 'p_max'), needsApproval('none')],
    ['denied', tries(ana, 'viewer', 'p_denied'), needsApproval('denied')],
    ['expired', tries(kim, 'operator', 'p_over'), needsApproval('expired')],
    ['waiting', tries(kim, 'contributor', 'p_wait'), waiting('p_wait')],
    ['waiting, and none named', tries(kim, 'contributor'), waiting('p_wait')],
    ['waiting, and another named', tries(kim, 'contributor', 'p_ana'), waiting('p_wait')],
  ]);
  // The right one is there, but it is not the one that was named.
  const before = dump(room.raw());
  refusedAs(await tries(ana, 'operator', 'p_role')(), 'approvalRequired');
  assert.deepEqual(dump(room.raw()), before);
});

test('a role change: asked, approved, made, and the approval works once', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  const max = await joined(room, 'max', 'owner');
  setRule(room, 'role-change', { requiredFor: ['owner'] });
  const memberId = ana.id;
  const { id: approvalId, expiresAt } = ok(
    await ask(room, owner, { subject: roleChange(memberId, 'operator') }),
  );
  const promote = { role: 'operator', approvalId } as const;
  await allRefused(room, [
    ['waiting', () => change(room, owner, memberId, promote), waiting(approvalId, expiresAt)],
  ]);
  ok(await settle(room, max, approvalId));
  const log = await changes(room, memberId, promote, { role: 'operator' });
  const data = { memberId, from: 'contributor', to: 'operator', approvalId };
  assert.deepEqual(deeds(log), [
    [...byPerson(owner), 'approval.used', { approvalId }],
    [...byPerson(owner), 'member.role-changed', data],
  ]);
  assert.deepEqual(fate(room, approvalId), ['used', memberId]);

  // Back again, with one that is approved but not named.
  addApprovals(room, approval('p_back', owner, roleChange(memberId, 'contributor')));
  const back = await changes(room, memberId, { role: 'contributor' }, { role: 'contributor' });
  assert.deepEqual(kinds(back), ['approval.used', 'member.role-changed']);
  assert.deepEqual(fate(room, 'p_back'), ['used', memberId]);
  await allRefused(room, [
    ['used', () => change(room, owner, memberId, promote), needsApproval('used')],
  ]);
});

// What it does to work under way.

test('a new viewer loses the leases they hold and those kept for them, and nothing else', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  setRule(room, 'role-change', { requiredFor: ['owner'] });
  addApprovals(room, approval('p_1', owner, roleChange(ana.id, 'viewer')));
  await did(room, ana, 'POST /v1/tasks', { headers: as('s_ana'), body: { title: 'Paint it.' } });
  ok(await handOff(room, ben, ana));
  const keptFor = ({ id }: Person): Partial<Lease> => ({ state: 'pending', reservedFor: id });
  addLease(room, ana, 's_ana', ['l_live', 1, 'a/**', 'a.md']);
  addLease(room, ana, 's_ana2', ['l_kept', 2, 'b/**'], keptFor(ana));
  addLease(room, ben, 's_ben', ['l_from-ben', 3, 'c/**'], keptFor(ana));
  addLease(room, ana, 's_ana', ['l_to-ben', 4, 'd/**'], keptFor(ben));
  addLease(room, ben, 's_ben', ['l_ben', 5, 'e/**']);
  const leases = () => room.store().read((tx) => tx.leaseTable().leases);
  const others = () =>
    room.store().read((tx) => ({
      sessions: [...tx.sessions().values()],
      tasks: tx.memory.tasks(),
      handoffs: tx.memory.handoffs(),
    }));
  const [before, held] = [others(), leases()];
  assert.deepEqual([before.tasks.length, before.handoffs.length], [1, 1]);

  // An editor who stays one keeps them.
  setRule(room, 'role-change', { requiredFor: [] });
  for (const role of ['owner', 'contributor', 'operator'] as const) {
    await changes(room, ana.id, { role }, { role });
    assert.deepEqual(leases(), held, role);
  }
  setRule(room, 'role-change', { requiredFor: ['owner'] });

  const log = await changes(room, ana.id, { role: 'viewer' }, { role: 'viewer' });
  assert.deepEqual(
    leases().map(({ id }) => id),
    ['l_to-ben', 'l_ben'],
  );
  assert.deepEqual(others(), before);
  const [used, ...rest] = deeds(log);
  assert.deepEqual(used, [...byPerson(owner), 'approval.used', { approvalId: 'p_1' }]);
  const data = { memberId: ana.id, from: 'operator', to: 'viewer', approvalId: 'p_1' };
  assert.deepEqual(rest.pop(), [...byPerson(owner), 'member.role-changed', data]);
  const released = held
    .slice(0, 3)
    .map(({ id: leaseId, globs, fence, expiresAt }) => [
      ...[...byPerson(owner), 'lease.released'],
      { leaseId, globs, fence, expiresAt },
    ]);
  const sorted = (list: unknown[]) => list.map((one) => JSON.stringify(one)).sort();
  assert.deepEqual(sorted(rest), sorted(released));
  ok(await claim(room, ben, as('s_ben'), ['a/**']));
  assert.equal(stored(room, kim.id).role, 'viewer');
});

test('the events of one request come in the order that D-117 gives', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  setRule(room, 'role-change', { requiredFor: ['owner'] });
  addApprovals(room, approval('p_1', owner, roleChange(ana.id, 'viewer')));
  addLease(room, ana, 's_ana', ['l_1', 1, 'a/**']);
  const body = { name: 'anna', role: 'viewer', caps: CAPS } as const;
  assert.deepEqual(kinds(await changes(room, ana.id, body, body)), [
    'approval.used',
    'lease.released',
    'member.role-changed',
    'member.changed',
  ]);
});

test('a new role counts at once, in a session that is open and for an approval that waits', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const runs = (callId: Id) =>
    decide(room, ana, { callId, action: 'execute', paths: null }, as('s_ana'));
  allowed(await runs('c_1'));
  addApprovals(room, approval('p_1', ben, edit(CI), { state: 'pending' }));
  const needs = byRole('contributor', 'owner', 'operator');
  await allRefused(room, [['as a contributor', () => settle(room, ana, 'p_1'), needs]]);
  ok(await change(room, owner, ana.id, { role: 'operator' }));
  ok(await settle(room, ana, 'p_1'));

  ok(await change(room, owner, ana.id, { role: 'viewer' }));
  denied(await runs('c_2'), byRole('viewer', ...EDITORS));
  refusedAs(await claim(room, ana, as('s_ana'), ['src/**']), 'roleDenied');
  ok(await change(room, owner, ana.id, { role: 'contributor' }));
  allowed(await runs('c_3'));
});

test('a new cap counts at once, with what the member did today', async (t) => {
  const room = await newTeam(t);
  const { ana, owner }: Team = room;
  const reads = (callId: Id) => decide(room, ana, { callId }, as('s_ana'));
  const cap = async (toolCallsPerDay: number | null, approvalsPerDay: number | null = null) =>
    ok(await change(room, owner, ana.id, { caps: { toolCallsPerDay, approvalsPerDay } }));
  allowed(await reads('c_1'));
  allowed(await reads('c_2'));
  await cap(2);
  denied(await reads('c_3'), capReached(2));
  await cap(3);
  allowed(await reads('c_3'));
  denied(await reads('c_4'), capReached(3));
  await cap(1);
  denied(await reads('c_4'), capReached(1));
  await cap(null, 0);
  allowed(await reads('c_4'));
  addLease(room, owner, 's_sam', ['l_1', 1, 'a/**']);
  const subject = { actionClass: 'lease-break', leaseId: 'l_1' } as const;
  refused(await call(room, 'POST /v1/approvals', { token: ana.token, body: { subject } }), {
    code: 'capReached',
    params: { cap: 'approvalsPerDay', limit: 0, resetsAt: at(MIDNIGHT) },
  });
});

// Adding, and what a revoked member approved (KC-152).

test('adding an owner or operator needs the approval that raising a member needs', async (t) => {
  const room = await newTeam(t);
  const { owner } = room;
  const add = (name: string, role: Role) =>
    act(room, owner, 'POST /v1/members', { body: { name, role } });
  ok(await add('lee', 'operator'));
  setRule(room, 'role-change', { requiredFor: ['owner'], approvers: ['owner'] });
  await allRefused(room, [
    ['owner', () => add('max', 'owner'), needsApproval('none')],
    ['operator', () => add('max', 'operator'), needsApproval('none')],
  ]);
  ok(await add('max', 'contributor'));
  ok(await add('noa', 'viewer'));
  setRule(room, 'role-change', { requiredFor: ['operator'], approvers: ['owner'] });
  ok(await add('pia', 'owner'));
});

test('what a revoked member approved does not count any more, unless it was used', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const olga = await joined(room, 'olga', 'operator');
  const approvedBy = async (person: Person, callId: Id, callHash: SaltedHash) => {
    ok(await decide(room, ana, { ...DELETE, callId, callHash }, as('s_ana')));
    const { id } = ok(await ask(room, ana, { callId }, as('s_ana')));
    ok(await settle(room, person, id));
    return id;
  };
  const [one, two, three] = [hash('1'), hash('2'), hash('3')];
  const used = await approvedBy(olga, 'c_1', one);
  allowed(await decide(room, ana, { ...DELETE, callId: 'c_1b', callHash: one }, as('s_ana')), used);
  const unused = await approvedBy(olga, 'c_2', two);
  const other = await approvedBy(ben, 'c_3', three);
  const log = await added(room, async () => ok(await revoke(room, olga.id)));
  assert.deepEqual(kinds(log), ['approval.expired', 'member.revoked']);
  assert.deepEqual(deeds(log)[0], [...byPerson(owner), 'approval.expired', { approvalId: unused }]);
  assert.deepEqual(
    [used, unused, other].map((id) => fate(room, id)[0]),
    ['used', 'expired', 'approved'],
  );
  const again = ok(
    await decide(room, ana, { ...DELETE, callId: 'c_2b', callHash: two }, as('s_ana')),
  );
  assert.equal(again.decision, 'deny');
  allowed(
    await decide(room, ana, { ...DELETE, callId: 'c_3b', callHash: three }, as('s_ana')),
    other,
  );
});
