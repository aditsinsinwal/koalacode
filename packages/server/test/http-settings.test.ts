/** KC-126. Reading and changing the room's settings over HTTP, and the room's name (D-117). */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type ApprovalPolicy,
  type Failure,
  type Id,
  parseRequest,
  type RoomSettings,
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
  breakLease,
  DELETE,
  decide,
  deeds,
  deletion,
  denied,
  did,
  newTeam,
  noApproval,
  settle,
} from './decide-helpers.ts';
import { dump, roomToken, SETTINGS } from './helpers.ts';
import {
  atOnce,
  createRoom,
  events,
  failureOf,
  invited,
  join_,
  joined,
  newRoom,
  newServer,
  ok,
  type Person,
  type Room,
  refusedAs,
} from './http-helpers.ts';

const CI = '.github/ci.yml';
const { approvalPolicy: POLICY } = SETTINGS;
const personOnly: Failure = { code: 'roleDenied', params: { reason: 'person-only' } };

const change = (room: Room, by: Person, body: Partial<RoomSettings>, headers = as()) =>
  act(room, by, 'PATCH /v1/settings', { body, headers });
const read = (room: Room) => did(room, room.owner, 'GET /v1/settings');
const stored = (room: Room) => room.store().read((tx) => tx.room()?.settings);

/** Changes settings and checks the answer. Returns the events. */
const changes = (room: Room, body: Partial<RoomSettings>, expected: RoomSettings) =>
  added(room, async () => {
    assert.deepEqual(ok(await change(room, room.owner, body)), expected);
    assert.deepEqual(await read(room), expected);
    assert.deepEqual(stored(room), expected);
  });

const policy = (over: Partial<ApprovalPolicy>): Partial<RoomSettings> => ({
  approvalPolicy: { ...POLICY, ...over },
});

test('only an owner outside a session reads and changes the settings', async (t) => {
  const room = await newTeam(t);
  const { ana, kim, owner } = room;
  const olga = await joined(room, 'olga', 'operator');
  room.store().write((tx) => {
    tx.addSession({ sessionId: 's_olga', client: 'codex', memberId: olga.id, ended: false });
  });
  assert.deepEqual(await read(room), SETTINGS);
  ok(await change(room, owner, { failMode: 'closed' }));

  const people = [
    ['operator', olga, 's_olga'],
    ['contributor', ana, 's_ana'],
    ['viewer', kim, 's_kim'],
  ] as const;
  const callers: [string, Person, Id | undefined, Failure][] = [
    ['agent of an owner', owner, 's_sam', personOnly],
    ...people.flatMap(([role, person, session]): [string, Person, Id | undefined, Failure][] => [
      [
        role,
        person,
        undefined,
        { code: 'roleDenied', params: { reason: 'role', role, needs: ['owner'] } },
      ],
      [`agent of a ${role}`, person, session, personOnly],
    ]),
  ];
  for (const [name, person, session, failure] of callers) {
    const headers = as(session);
    await allRefused(room, [
      [`${name} reads`, () => act(room, person, 'GET /v1/settings', { headers }), failure],
      [name, () => change(room, person, { failMode: 'open' }, headers), failure],
    ]);
  }
});

test('each setting that is sent replaces its whole old value, and the event only names it', async (t) => {
  const room = await newRoom(t);
  const { owner } = room;
  const values: RoomSettings = {
    roomName: 'Wattle',
    failMode: 'closed',
    retention: { events: { keep: 'until-deleted' }, content: { keep: 'days', days: 7 } },
    protectedPaths: ['docs/**'],
    approvalPolicy: { ...POLICY, 'lease-break': { requiredFor: ['owner'], approvers: ['owner'] } },
    briefTokenBudget: 900,
  };
  let now = SETTINGS;
  for (const name of Object.keys(values) as (keyof RoomSettings)[]) {
    const body = { [name]: values[name] };
    now = { ...now, ...body };
    const who = [`human:${owner.id}`, `human:${owner.id}`, 'shared'];
    const expected = [...who, 'settings.changed', { changed: [name] }];
    assert.deepEqual(deeds(await changes(room, body, now)), [expected], name);
  }
  assert.deepEqual(now, values);

  // All of them are sent, and two differ.
  const last: RoomSettings = { ...values, failMode: 'open', protectedPaths: [] };
  const [event, ...more] = await changes(room, last, last);
  assert.deepEqual(more, []);
  assert.ok(event?.kind === 'settings.changed');
  assert.deepEqual(Object.keys(event.data), ['changed']);
  assert.deepEqual([...event.data.changed].sort(), ['failMode', 'protectedPaths']);
  const { failMode, retention } = await did(room, owner, 'GET /v1/status');
  assert.deepEqual({ failMode, retention }, { failMode: 'open', retention: values.retention });
});

test('settings that are already so are no change', async (t) => {
  const room = await newRoom(t);
  const { events: ofEvents, content } = SETTINGS.retention;
  const reordered = Object.fromEntries(Object.entries(POLICY).reverse()) as ApprovalPolicy;
  const before = dump(room.raw());
  for (const body of [
    {},
    SETTINGS,
    { retention: { content, events: ofEvents } },
    { approvalPolicy: reordered },
  ]) {
    assert.deepEqual(await changes(room, body, SETTINGS), [], JSON.stringify(body));
  }
  assert.deepEqual(dump(room.raw()), before);
});

test('another order of a list is a change', async (t) => {
  const room = await newRoom(t);
  const approvers = (list: ApprovalPolicy['destructive']['approvers']) => ({
    approvalPolicy: { ...POLICY, destructive: { ...POLICY.destructive, approvers: list } },
  });
  const pairs: [Partial<RoomSettings>, Partial<RoomSettings>][] = [
    [{ protectedPaths: ['a/**', 'b/**'] }, { protectedPaths: ['b/**', 'a/**'] }],
    [approvers(['owner', 'operator']), approvers(['operator', 'owner'])],
  ];
  for (const [first, second] of pairs) {
    ok(await change(room, room.owner, first));
    const now = await did(room, room.owner, 'GET /v1/settings');
    const [event, ...more] = await changes(room, second, { ...now, ...second });
    assert.deepEqual([event?.data, more], [{ changed: Object.keys(second) }, []]);
  }
});

test('settings that core refuses change nothing, also when the others are right', async (t) => {
  const room = await newRoom(t);
  const { destructive: _left, ...incomplete } = POLICY;
  const bodies = [
    { roomName: '' },
    { roomName: 'x'.repeat(65) },
    { failMode: 'ajar' },
    { retention: { events: { keep: 'days', days: 30 } } },
    { protectedPaths: 'docs/**' },
    { approvalPolicy: incomplete },
    { briefTokenBudget: 1 },
    { briefTokenBudget: null },
    { colour: 'grey' },
  ];
  for (const wrong of bodies) {
    const body = { ...(!('failMode' in wrong) && { failMode: 'closed' }), ...wrong };
    const failure = failureOf(parseRequest('PATCH /v1/settings', body));
    const hint = JSON.stringify(wrong);
    await allRefused(room, [[hint, () => change(room, room.owner, body as never), failure]]);
  }
  ok(await change(room, room.owner, { failMode: 'closed' }));
});

test('of two changes at the same moment, neither undoes the other', async (t) => {
  const room = await newRoom(t);
  const one = (body: Partial<RoomSettings>) => ({
    ...{ method: 'PATCH', room, path: '/v1/settings', token: room.owner.token },
    body,
  });
  const answers = await atOnce([one({ roomName: 'Wattle' }), one({ briefTokenBudget: 900 })]);
  assert.deepEqual(
    answers.map(({ status }) => status),
    [200, 200],
  );
  assert.deepEqual(await read(room), { ...SETTINGS, roomName: 'Wattle', briefTokenBudget: 900 });
});

test('a new approval policy counts at once, also for an approval that waits', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const deletes = (callId: Id) => decide(room, ana, { ...DELETE, callId }, as('s_ana'));
  const { approvers } = POLICY.destructive;
  ok(await change(room, owner, policy({ destructive: { requiredFor: [], approvers } })));
  allowed(await deletes('c_1'));
  ok(await change(room, owner, policy({})));
  denied(await deletes('c_2'), noApproval('none', 'c_2'));

  addApprovals(room, approval('p_1', ana, deletion(), { state: 'pending' }));
  const { requiredFor } = POLICY.destructive;
  ok(await change(room, owner, policy({ destructive: { requiredFor, approvers: ['owner'] } })));
  refusedAs(await settle(room, ben, 'p_1'), 'roleDenied');
  ok(await settle(room, owner, 'p_1'));
  allowed(await deletes('c_3'), 'p_1');

  addLease(room, ana, 's_ana', ['l_1', 1, 'a/**']);
  const strict = { requiredFor: ['owner' as const], approvers: ['owner' as const] };
  ok(await change(room, owner, policy({ 'lease-break': strict, 'role-change': strict })));
  const promote = { id: ana.id, body: { role: 'operator' } } as const;
  await allRefused(
    room,
    (
      [
        ['lease-break', () => breakLease(room, owner, 'l_1')],
        ['role-change', () => act(room, owner, 'PATCH /v1/members/{id}', promote)],
      ] as const
    ).map(([actionClass, request]) => {
      const params = { actionClass, approvers: ['owner' as const], previous: 'none' as const };
      return [
        actionClass,
        request,
        { code: 'approvalRequired', params: { ...params, callId: null } },
      ];
    }),
  );
});

test('new protected paths count at once, and the old ones no longer do', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  const runs = (callId: Id, path: string) =>
    decide(room, ana, { callId, action: 'execute', paths: [path] }, as('s_ana'));
  const isProtected = (callId: Id, path: string): Failure => ({
    code: 'protectedPath',
    params: { paths: [path], approvers: ['owner', 'operator'], callId },
  });
  allowed(await runs('c_1', 'docs/a.md'));
  denied(await runs('c_2', CI), isProtected('c_2', CI));
  ok(await change(room, owner, { protectedPaths: ['docs/**'] }));
  denied(await runs('c_3', 'docs/a.md'), isProtected('c_3', 'docs/a.md'));
  allowed(await runs('c_4', CI));
});

// The name of the room.

const SECRET_NAME = `Billabong ${roomToken}`;
const SAFE_NAME = 'Billabong [redacted]';

/** Nobody is told the secret, and the file doesn't hold it. */
async function hidesSecret(room: Room) {
  assert.equal(stored(room)?.roomName, SAFE_NAME);
  const { code } = await invited(room, 'ana');
  const { room: seen, token } = ok(await join_(room, code));
  assert.equal(seen.name, SAFE_NAME);
  const ana = { id: '', token };
  assert.equal((await did(room, ana, 'GET /v1/status')).room.name, SAFE_NAME);
  await did(room, ana, 'GET /v1/brief');
  const shown = [room.answers.map(({ text }) => text), events(room), dump(room.raw())];
  assert.equal(JSON.stringify(shown).includes(roomToken), false);
}

test('a secret in the name is redacted when the room is made', async (t) => {
  const running = await newServer(t);
  const made = ok(await createRoom(running, { settings: { ...SETTINGS, roomName: SECRET_NAME } }));
  assert.equal(made.room.name, SAFE_NAME);
  await hidesSecret(Object.assign(running, { owner: { id: made.member.id, token: made.token } }));
});

test('a secret in a new name is redacted, and the same one again is no change', async (t) => {
  const room = await newRoom(t);
  const expected = { ...SETTINGS, roomName: SAFE_NAME };
  const log = await changes(room, { roomName: SECRET_NAME }, expected);
  assert.deepEqual(
    log.map(({ data }) => data),
    [{ changed: ['roomName'] }],
  );
  assert.deepEqual(await changes(room, { roomName: SECRET_NAME }, expected), []);
  await hidesSecret(room);
});

test('a name that redaction made longer than 64 characters is cut there', async (t) => {
  // 64 characters, and the marker is longer than what it replaces.
  const roomName = `${'x'.repeat(50)} password=abcd`;
  assert.equal(roomName.length, 64);
  const cut = `${'x'.repeat(50)} password=[red`;
  const running = await newServer(t);
  const made = ok(await createRoom(running, { settings: { ...SETTINGS, roomName } }));
  assert.equal(made.room.name, cut);

  const room = await newRoom(t);
  const expected = { ...SETTINGS, roomName: cut };
  assert.equal((await changes(room, { roomName }, expected)).length, 1);
  assert.deepEqual(await changes(room, { roomName }, expected), []);
  assert.deepEqual(await changes(room, { roomName: cut }, expected), []);
});
