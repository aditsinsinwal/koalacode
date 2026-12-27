/** KC-113. Approvals over HTTP: asking, deciding, reading, and whole flows with decide and leases. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ActionClass, Approval, DecideRequest, Failure, Id, Role } from '@koalacode/core';

import {
  addApprovals,
  added,
  addLease,
  allowed,
  approval,
  as,
  ask,
  breakLease,
  claim,
  DELETE,
  decide,
  deeds,
  deletion,
  denied,
  EDITORS,
  edit,
  fate,
  hash,
  kinds,
  MIDNIGHT,
  moveTo,
  newTeam,
  noApproval,
  report,
  send,
  setRule,
  settle,
  type Team,
} from './decide-helpers.ts';
import { at, dump } from './helpers.ts';
import {
  type Answer,
  atOnce,
  call,
  HOUR,
  invited,
  joined,
  newRoom,
  noItem,
  ok,
  type Person,
  type Room,
  refused,
  refusedAs,
} from './http-helpers.ts';

const DAY = 24 * HOUR;
const CI = '.github/ci.yml';
const decided: Failure = { code: 'alreadyDecided', params: { what: 'approval' } };
const ownRequest: Failure = { code: 'roleDenied', params: { reason: 'own-request' } };
const breaking = (leaseId: Id) => ({ actionClass: 'lease-break', leaseId }) as const;
const role = (memberId: Id, to: Role) =>
  ({ actionClass: 'role-change', memberId, role: to }) as const;

const byId = (room: Room, { token }: Person, id: Id) =>
  call(room, 'GET /v1/approvals/{id}', { token, id });
const list = async (room: Room, { token }: Person, query = '') =>
  ok(await call(room, 'GET /v1/approvals', { token, query }));
const ids = (items: Approval[]) => items.map(({ id }) => id);

function capApprovals(room: Room, { id }: Person, approvalsPerDay: number): void {
  room.store().write((tx) => {
    const member = tx.member(id) ?? assert.fail(id);
    tx.saveMember({ ...member, caps: { toolCallsPerDay: null, approvalsPerDay } });
  });
}

/** Each is refused like this, and nothing changes. */
async function allRefused(room: Room, cases: [string, () => Promise<Answer>, Failure][]) {
  for (const [name, send, failure] of cases) {
    const before = dump(room.raw());
    refused(await send(), failure, name);
    assert.deepEqual(dump(room.raw()), before, name);
  }
}

/** Has a call decided, whatever the answer is. */
const tried = async (
  room: Team,
  person: Person,
  callId: Id,
  over: Partial<DecideRequest>,
  session?: Id,
) => ok(await decide(room, person, { callId, ...over }, as(session)));

// Reading.

test('one that ran out is shown as expired, and reading ends nothing', async (t) => {
  const room = await newTeam(t);
  const { ana, kim } = room;
  const ends = { expiresAt: at(60) };
  const all = [
    approval('p_1', ana, deletion(), { ...ends, state: 'pending' }),
    approval('p_2', ana, edit(CI), { ...ends, requestedAt: at(1) }),
    approval('p_3', ana, deletion(), { ...ends, requestedAt: at(2), state: 'denied' }),
    approval('p_4', ana, deletion(), { requestedAt: at(3), state: 'pending' }),
  ];
  addApprovals(room, ...all);
  const states = async () => (await list(room, kim)).items.map(({ state }) => state);
  assert.deepEqual((await list(room, kim)).items, all.toReversed());
  const before = dump(room.raw());
  moveTo(room, 60);
  assert.deepEqual(await states(), ['pending', 'denied', 'expired', 'expired']);
  for (const each of all.slice(0, 2)) {
    assert.deepEqual(ok(await byId(room, kim, each.id)), { ...each, state: 'expired' });
  }
  for (const each of all.slice(2)) assert.deepEqual(ok(await byId(room, kim, each.id)), each);
  const filters: [string, Id[]][] = [
    ['?state=pending', ['p_4']],
    ['?state=approved', []],
    ['?state=expired', ['p_2', 'p_1']],
    ['?actionClass=destructive', ['p_4', 'p_3', 'p_1']],
    ['?actionClass=destructive&state=expired', ['p_1']],
    ['?actionClass=role-change', []],
  ];
  for (const [query, expected] of filters) {
    const { items, nextCursor } = await list(room, kim, query);
    assert.deepEqual([ids(items), nextCursor], [expected, null], query);
  }
  refused(await byId(room, kim, 'p_none'), noItem);
  assert.deepEqual(dump(room.raw()), before);
});

test('pages neither repeat nor leave out an approval', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim } = room;
  // Several at the same moment.
  const all = Array.from({ length: 7 }, (_, index) =>
    approval(`p_${index}`, ana, index === 3 ? edit(CI) : deletion(), {
      state: 'pending',
      requestedAt: at(Math.floor(index / 3)),
    }),
  );
  addApprovals(room, ...all);
  const order = ids((await list(room, kim)).items);
  assert.deepEqual([...order].sort(), ids(all));
  assert.equal(order[0], 'p_6');
  assert.deepEqual(order.slice(1, 4).sort(), ['p_3', 'p_4', 'p_5']);

  const query = '?state=pending&actionClass=destructive&limit=2';
  const expected = order.filter((id) => id !== 'p_3');
  let page = await list(room, kim, query);
  const seen = ids(page.items);
  assert.equal(seen.length, 2);
  // What changes in between moves nothing: a new one, and the last one seen is decided.
  moveTo(room, 10);
  addApprovals(room, approval('p_new', ana, deletion(), { requestedAt: at(9), state: 'pending' }));
  ok(await settle(room, ben, seen[1] ?? ''));
  while (page.nextCursor !== null) {
    assert.ok(seen.length < 10, 'it never ends');
    page = await list(room, kim, `${query}&cursor=${encodeURIComponent(page.nextCursor)}`);
    seen.push(...ids(page.items));
  }
  assert.deepEqual(seen, expected);
  const unknown = { token: kim.token, query: '?cursor=wombat' };
  refused(await call(room, 'GET /v1/approvals', unknown), noItem, 'an unknown cursor');
});

test('a page has 100 approvals unless it is asked for fewer', async (t) => {
  const room = await newTeam(t);
  const many = Array.from({ length: 101 }, (_, index) =>
    approval(`p_${index}`, room.ana, deletion(), { requestedAt: at(index - 200) }),
  );
  addApprovals(room, ...many);
  const { items, nextCursor } = await list(room, room.kim);
  assert.deepEqual(ids(items), ids(many.slice(1).reverse()));
  const last = await list(room, room.kim, `?cursor=${encodeURIComponent(nextCursor ?? '')}`);
  assert.deepEqual([ids(last.items), last.nextCursor], [['p_0'], null]);
});

// Asking.

test('the subject comes from the recorded call, and asking again gives the same one', async (t) => {
  const room = await newTeam(t);
  const { ana, kim } = room;
  const paths = ['src/a.ts', CI];
  await tried(room, ana, 'c_1', { ...DELETE, paths }, 's_quiet');
  const principal = (headers: ReturnType<typeof as>): Approval['requestedBy'] =>
    headers['Koala-Subagent'] === undefined
      ? `agent:codex:${headers['Koala-Session'] ?? ''}`
      : `subagent:codex:${headers['Koala-Subagent']}`;
  const asked = async (subject: Approval['subject'], session: ReturnType<typeof as>) => {
    let id = '';
    const log = await added(room, async () => {
      const made = ok(await ask(room, ana, { callId: 'c_1' }, session));
      id = made.id;
      const open = { state: 'pending', requestedBy: principal(session) } as const;
      assert.deepEqual(made, approval(id, ana, subject, open));
      assert.deepEqual(ok(await byId(room, kim, id)), made);
      // From anywhere, while it is pending.
      assert.deepEqual(ok(await ask(room, ana, { callId: 'c_1' })), made);
      assert.deepEqual(ok(await ask(room, ana, { callId: 'c_1' }, as('s_ana2'))), made);
    });
    const channel = session['Koala-Session'] === 's_quiet' ? 'private' : 'shared';
    const data = { approvalId: id, subject, expiresAt: at(DAY) };
    const who = [principal(session), `human:${ana.id}`, channel];
    assert.deepEqual(deeds(log), [[...who, 'approval.requested', data]]);
    const { items } = ok(await call(room, 'GET /v1/events', { token: kim.token }));
    assert.deepEqual(items.at(-1), log[0], 'everyone sees it');
    return id;
  };
  // Protected paths first, and only those paths.
  const first = await asked(edit(CI), as('s_ana', 'a_2'));
  ok(await settle(room, room.owner, first));
  const second = await asked(deletion(paths), as('s_quiet'));
  ok(await settle(room, room.owner, second));
  refused(await ask(room, ana, { callId: 'c_1' }), noItem, 'it lacks none');
  // After a denial, a new one.
  await tried(room, ana, 'c_2', { ...DELETE, callHash: hash('e') });
  const { id } = ok(await ask(room, ana, { callId: 'c_2' }));
  ok(await settle(room, room.owner, id, 'denied'));
  assert.notEqual(ok(await ask(room, ana, { callId: 'c_2' })).id, id);
});

test('the call is the newest with that id by the same person, judged by the policy of now', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const asks = (person: Person, callId: Id) => () => ask(room, person, { callId });
  await tried(room, ana, 'c_1', DELETE, 's_ana');
  await tried(room, ben, 'c_1', { ...DELETE, callHash: hash('b'), paths: ['ben'] }, 's_ben');
  await tried(room, ben, 'c_ben', DELETE);
  await tried(room, ana, 'c_read', { paths: [CI] });
  await tried(room, owner, 'c_sam', { action: 'execute', paths: [CI] });
  await allRefused(room, [
    ['never recorded', asks(ana, 'c_none'), noItem],
    ['of someone else', asks(ana, 'c_ben'), noItem],
    ['a read', asks(ana, 'c_read'), noItem],
    ['the owner needs none', asks(owner, 'c_sam'), noItem],
  ]);
  assert.equal(ok(await ask(room, ana, { callId: 'c_1' })).callHash, hash('d'));
  // Newer ones, from another session and at the same moment.
  await tried(room, ana, 'c_1', { ...DELETE, callHash: hash('e'), paths: ['x'] }, 's_ana2');
  const newer = ok(await ask(room, ana, { callId: 'c_1' }, as('s_ana')));
  assert.deepEqual([newer.callHash, newer.subject], [hash('e'), deletion(['x'])]);
  // The first one again, so it is the newest once more.
  await tried(room, ana, 'c_1', DELETE, 's_ana');
  assert.equal(ok(await ask(room, ana, { callId: 'c_1' })).callHash, hash('d'));
  await tried(room, ana, 'c_1', {}, 's_ana');
  refused(await ask(room, ana, { callId: 'c_1' }), noItem, 'the newest needs none');

  setRule(room, 'protected-path', { requiredFor: ['owner'] });
  assert.deepEqual(ok(await ask(room, owner, { callId: 'c_sam' })).subject, edit(CI));
  setRule(room, 'destructive', { requiredFor: [] });
  refused(await ask(room, ben, { callId: 'c_1' }), noItem, 'no longer needed');
});

test('a break or a role change is asked for only if it can matter', async (t) => {
  const room = await newTeam(t);
  const { ana, owner, kim } = room;
  const invitee = await invited(room, 'lee');
  addLease(room, ana, 's_ana', ['l_1', 1, 'a/**']);
  addLease(room, ana, 's_ana', ['l_over', 2, 'b/**'], { expiresAt: at(60) });
  const gone = await joined(room, 'gone');
  room.store().write((tx) => {
    const member = tx.member(gone.id) ?? assert.fail();
    tx.saveMember({ ...member, name: 'forgotten-1', state: 'forgotten' });
  });
  moveTo(room, 60);
  const asks = (subject: ReturnType<typeof breaking> | ReturnType<typeof role>) => () =>
    ask(room, owner, { subject });
  await allRefused(room, [
    ['no lease', asks(breaking('l_none')), noItem],
    ['a lease that is over', asks(breaking('l_over')), noItem],
    ['no member', asks(role('m_none', 'viewer')), noItem],
    ['a forgotten member', asks(role(gone.id, 'viewer')), noItem],
  ]);
  refusedAs(await ask(room, kim, { subject: breaking('l_1') }), 'roleDenied');
  const subjects = [
    ...[breaking('l_1'), role(ana.id, 'viewer')],
    ...[role(ana.id, 'operator'), role(invitee.id, 'viewer')],
  ];
  for (const subject of subjects) {
    const made = ok(await ask(room, owner, { subject }));
    const times = { requestedAt: at(60), expiresAt: at(60 + DAY) };
    const expected = approval(made.id, owner, subject, { state: 'pending', ...times });
    assert.deepEqual(made, expected);
    assert.deepEqual(ok(await ask(room, owner, { subject })), made);
  }
  assert.equal((await list(room, kim)).items.length, subjects.length);
});

test('the cap counts new requests of a person on this UTC day', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  capApprovals(room, ana, 2);
  const reached = (limit: number, resetsAt = at(MIDNIGHT)): Failure => ({
    code: 'capReached',
    params: { cap: 'approvalsPerDay', limit, resetsAt },
  });
  const calls = ['1', '2', '3', '4'];
  for (const digit of calls) {
    await tried(room, ana, `c_${digit}`, { ...DELETE, callHash: hash(digit) }, 's_ana');
  }
  const asks = (digit: string, session?: Id) =>
    ask(room, ana, { callId: `c_${digit}` }, as(session));
  const { id } = ok(await asks('1', 's_ana'));
  ok(await asks('1'));
  ok(await asks('2', 's_ana2'));
  await allRefused(room, [['the third', () => asks('3', 's_quiet'), reached(2)]]);
  ok(await asks('2'));
  // It stays counted once it is decided. Nobody else's cap is touched.
  ok(await settle(room, ben, id, 'denied'));
  refused(await asks('1'), reached(2), 'after a denial');
  await tried(room, ben, 'c_1', DELETE);
  ok(await ask(room, ben, { callId: 'c_1' }));
  moveTo(room, MIDNIGHT - 0.001);
  refused(await asks('3'), reached(2), 'just before midnight');
  moveTo(room, MIDNIGHT);
  ok(await asks('3'));
  // Yesterday's is still pending, and is returned.
  ok(await asks('2'));
  capApprovals(room, ana, 1);
  refused(await asks('4'), reached(1, at(MIDNIGHT + DAY)));
  capApprovals(room, ana, 0);
  ok(await asks('3'));
});

test("what others asked for doesn't count toward a person's cap", async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  capApprovals(room, ana, 1);
  addApprovals(room, approval('p_ben', ben, deletion(), { state: 'pending' }));
  await tried(room, ana, 'c_1', DELETE);
  ok(await ask(room, ana, { callId: 'c_1' }));
});

test('an approval that another call with the same id used is not enough', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  addApprovals(room, approval('p_1', ana, edit(CI)));
  const execute: Partial<DecideRequest> = { action: 'execute', paths: [CI] };
  allowed(await decide(room, ana, { callId: 'c_1', ...execute }), 'p_1');
  refused(await ask(room, ana, { callId: 'c_1' }), noItem, 'this call used it');
  await tried(room, ana, 'c_1', { ...execute, callHash: hash('b') });
  assert.deepEqual(ok(await ask(room, ana, { callId: 'c_1' })).subject, edit(CI));
});

test('what a client reports about a call does not hide its decision', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  await tried(room, ana, 'c_1', DELETE, 's_ana');
  const data = {
    ...{ callId: 'c_1', toolName: 'Tool', paths: null, durationMs: 1 },
    ...{ offline: false, occurredAt: at(0) },
  };
  ok(await send(room, ana, 's_ana', report('r_1', { kind: 'tool.failed', data })));
  assert.deepEqual(ok(await ask(room, ana, { callId: 'c_1' })).subject, deletion());
});

// Deciding.

test('the policy says who decides, the first decision wins, and nobody decides their own', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  const open = { state: 'pending' } as const;
  addApprovals(
    room,
    approval('p_del', ana, deletion(), open),
    approval('p_edit', ana, edit(CI), open),
    approval('p_no', ana, deletion(), open),
    approval('p_used', ana, deletion(), { state: 'approved' }),
    approval('p_over', ana, deletion(), { ...open, expiresAt: at(60) }),
  );
  room.store().write((tx) => {
    const used = tx.approvals().find((each) => each.approval.id === 'p_used') ?? assert.fail();
    tx.saveApproval({ ...used.approval, state: 'used' }, 'c_0');
  });
  moveTo(room, 60);
  const byRole = (is: Role, ...needs: Role[]): Failure => ({
    code: 'roleDenied',
    params: { reason: 'role', role: is, needs },
  });
  const personOnly: Failure = { code: 'roleDenied', params: { reason: 'person-only' } };
  await allRefused(room, [
    ['unknown', () => settle(room, ana, 'p_none'), noItem],
    ['own', () => settle(room, ana, 'p_del'), ownRequest],
    ['own denial', () => settle(room, ana, 'p_del', 'denied'), ownRequest],
    ['a role', () => settle(room, ben, 'p_edit'), byRole('contributor', 'owner', 'operator')],
    ['a viewer', () => settle(room, kim, 'p_del'), byRole('viewer', ...EDITORS)],
    ['an agent', () => settle(room, ben, 'p_del', 'approved', as('s_ben')), personOnly],
    ['used', () => settle(room, ben, 'p_used'), decided],
    ['over', () => settle(room, ben, 'p_over'), decided],
  ]);
  const cases = [
    ['p_del', ben, 'approved'],
    ['p_edit', owner, 'approved'],
    ['p_no', ben, 'denied'],
  ] as const;
  for (const [id, person, state] of cases) {
    const before = ok(await byId(room, kim, id));
    const decidedBy = `human:${person.id}` as const;
    const after = { ...before, state, decidedBy, decidedAt: at(60) };
    const log = await added(room, async () =>
      assert.deepEqual(ok(await settle(room, person, id, state)), after),
    );
    const own = deeds(log).filter(([, , , kind]) => kind !== 'approval.expired');
    const data = { approvalId: id, state, soleHumanSelfApproval: false };
    assert.deepEqual(own, [[decidedBy, decidedBy, 'shared', 'approval.decided', data]]);
    assert.deepEqual(ok(await byId(room, kim, id)), after);
    await allRefused(room, [
      ['again', () => settle(room, person, id, state), decided],
      ['the other way', () => settle(room, owner, id, 'denied'), decided],
    ]);
  }
});

test('of two who decide at once, the first wins', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  addApprovals(room, approval('p_1', ana, deletion(), { state: 'pending' }));
  const path = '/v1/approvals/p_1/decision';
  let answers: Answer[] = [];
  const log = await added(room, async () => {
    answers = await atOnce([
      { room, path, token: ben.token, body: { decision: 'approved' } },
      { room, path, token: owner.token, body: { decision: 'denied' } },
    ]);
  });
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
  refused(answers.find(({ status }) => status === 409) ?? assert.fail(), decided);
  assert.deepEqual(kinds(log), ['approval.decided']);
});

test('the only active person approves their own request, and it says so', async (t) => {
  const room = await newRoom(t);
  const { owner } = room;
  await invited(room, 'lee');
  // Whatever the policy says.
  setRule(room, 'destructive', { approvers: ['operator'] });
  const open = { state: 'pending' } as const;
  addApprovals(room, approval('p_1', owner, deletion(), open));
  addApprovals(room, approval('p_2', owner, deletion(), open));
  for (const [id, state, alone] of [
    ['p_1', 'approved', true],
    ['p_2', 'denied', false],
  ] as const) {
    const log = await added(room, async () => {
      const after = ok(await settle(room, owner, id, state));
      assert.deepEqual([after.state, after.soleHumanSelfApproval], [state, alone]);
    });
    const data = { approvalId: id, state, soleHumanSelfApproval: alone };
    assert.deepEqual(log.at(-1)?.data, data);
  }
});

// Whole flows.

test('a deletion: denied, asked, approved, allowed once, denied', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const tries = (callId: Id) => decide(room, ana, { ...DELETE, callId }, as('s_ana'));
  let id = '';
  const log = await added(room, async () => {
    denied(await tries('c_1'), noApproval('none', 'c_1'));
    id = ok(await ask(room, ana, { callId: 'c_1' }, as('s_ana'))).id;
    ok(await settle(room, ben, id));
    allowed(await tries('c_2'), id);
    denied(await tries('c_3'), noApproval('used', 'c_3'));
  });
  assert.deepEqual(kinds(log), [
    ...['tool.decided', 'approval.requested', 'approval.decided'],
    ...['approval.used', 'tool.decided', 'tool.decided'],
  ]);
  assert.deepEqual(fate(room, id), ['used', 'c_2']);
  assert.equal(ok(await byId(room, ben, id)).state, 'used');
  assert.notEqual(ok(await ask(room, ana, { callId: 'c_3' })).id, id);
});

test('a protected path: claimed, denied, asked, approved, written once, denied', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  const { id: leaseId, fence, expiresAt } = ok(await claim(room, ana, as('s_ana'), ['.github/**']));
  const tries = (callId: Id) => {
    const body = { callId, action: 'write' as const, paths: [CI], leases: [{ leaseId, fence }] };
    return decide(room, ana, body, as('s_ana'));
  };
  const isProtected = (callId: Id): Failure => ({
    code: 'protectedPath',
    params: { paths: [CI], approvers: ['owner', 'operator'], callId },
  });
  denied(await tries('c_1'), isProtected('c_1'));
  const { id } = ok(await ask(room, ana, { callId: 'c_1' }, as('s_ana')));
  ok(await settle(room, owner, id));
  allowed(await tries('c_2'), id, [{ id: leaseId, expiresAt }]);
  denied(await tries('c_3'), isProtected('c_3'));
});

test('a break: claimed, written, asked, approved, broken, and the next write is stale', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const olga = await joined(room, 'olga', 'operator');
  setRule(room, 'lease-break', { requiredFor: ['operator'] });
  const { id: leaseId, fence, expiresAt } = ok(await claim(room, ana, as('s_ana'), ['src/**']));
  const writes = (callId: Id) => {
    const leases = [{ leaseId, fence }];
    const body = { callId, action: 'write' as const, paths: ['src/a.ts'], leases };
    return decide(room, ana, body, as('s_ana'));
  };
  allowed(await writes('c_1'), null, [{ id: leaseId, expiresAt }]);
  const actionClass: ActionClass = 'lease-break';
  refused(await breakLease(room, olga, leaseId), {
    code: 'approvalRequired',
    params: { actionClass, approvers: ['owner', 'operator'], previous: 'none', callId: null },
  });
  const { id } = ok(await ask(room, olga, { subject: breaking(leaseId) }));
  refusedAs(await breakLease(room, olga, leaseId, id), 'approvalPending');
  ok(await settle(room, owner, id));
  allowed(await writes('c_2'), null, [{ id: leaseId, expiresAt }]);
  ok(await breakLease(room, olga, leaseId, id));
  denied(await writes('c_3'), { code: 'staleFence', params: { leaseId, presented: fence } });
  assert.deepEqual(fate(room, id), ['used', leaseId]);
  ok(await claim(room, ben, as('s_ben'), ['src/**']));
  denied(await writes('c_4'), { code: 'staleFence', params: { leaseId, presented: fence } });
});
