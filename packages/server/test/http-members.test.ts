/** KC-111. The way into a room: setup code, room, member, invite, join, revoke. */
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';

import { API_VERSION, type Member, parseQuery, parseRequest } from '@koalacode/core';

import { at, dump, SETTINGS } from './helpers.ts';
import {
  atOnce,
  badToken,
  call,
  createRoom,
  events,
  FROM,
  failureOf,
  HOUR,
  INVITE,
  invalid,
  invite,
  invited,
  join_,
  joined,
  listening,
  newRoom,
  newServer,
  noItem,
  ok,
  type Person,
  type Room,
  type Running,
  refused,
  refusedAs,
  revoke,
  secret,
  started,
  works,
} from './http-helpers.ts';

const TOKEN = /^kc_[\w-]{43}$/;
const INVITE_CODE = /^inv_[\w-]{43}$/;
const SETUP_CODE = /^setup_[\w-]{43}$/;
const ID = /^[\w-]{1,64}$/;
const NO_CAPS = { toolCallsPerDay: null, approvalsPerDay: null };

const memberOf = (room: Running, id: string): Member =>
  room.store().read((tx) => tx.member(id)) ?? assert.fail(`no member ${id}`);

/** The request is refused and leaves the file as it was. */
async function changesNothing(room: Running, work: () => Promise<void>) {
  const before = dump(room.raw());
  await work();
  assert.deepEqual(dump(room.raw()), before);
}

test('the whole way: setup code, room, member, invite, join, a call, revoke', async (t) => {
  const running = await newServer(t);
  const health = async () => ok(await call(running, 'GET /v1/health'));
  const { serverVersion, ...before } = await health();
  assert.match(serverVersion, /^\d+\.\d+\.\d+/);
  assert.deepEqual(before, { status: 'ok', apiVersion: API_VERSION, roomReady: false });
  assert.match(running.server.setupCode ?? '', SETUP_CODE);

  const made = ok(await createRoom(running));
  assert.match(made.token, TOKEN);
  assert.match(made.room.id, ID);
  assert.match(made.member.id, ID);
  assert.deepEqual(made, {
    room: { id: made.room.id, name: SETTINGS.roomName },
    member: { id: made.member.id, name: 'sam', role: 'owner' },
    token: made.token,
    expiresAt: null,
  });
  assert.deepEqual(await health(), { serverVersion, ...before, roomReady: true });
  assert.equal(running.server.setupCode, null);

  const token = made.token;
  const added = ok(
    await call(running, 'POST /v1/members', { token, body: { name: 'ana', role: 'viewer' } }),
  );
  const { id } = added.member;
  assert.match(id, ID);
  assert.match(added.invite.code, INVITE_CODE);
  assert.deepEqual(added, {
    member: { id, name: 'ana', role: 'viewer', state: 'invited', caps: NO_CAPS, joinedAt: null },
    invite: { code: added.invite.code, expiresAt: at(INVITE) },
  });

  const came = ok(await join_(running, added.invite.code));
  assert.match(came.token, TOKEN);
  assert.deepEqual(came, {
    room: made.room,
    member: { id, name: 'ana', role: 'viewer' },
    token: came.token,
    expiresAt: null,
  });
  await works(running, came.token);

  const answer = ok(await call(running, 'POST /v1/members/{id}/revoke', { token, id, body: {} }));
  assert.deepEqual(answer, { tokensRevoked: 1 });
  refused(await call(running, 'GET /v1/goal', { token: came.token }), badToken('revoked'));
  await works(running, token);
});

// The room.

test('the room and its owner are stored', async (t) => {
  const room = await newRoom(t);
  const stored = room.store().read((tx) => ({ room: tx.room(), members: tx.members() }));
  assert.match(stored.room?.id ?? '', ID);
  assert.deepEqual(stored.room?.settings, SETTINGS);
  const { id } = room.owner;
  assert.deepEqual(stored.members, [
    { id, name: 'sam', role: 'owner', state: 'active', caps: NO_CAPS, joinedAt: at(0) },
  ]);
});

test('a wrong setup code is refused in one way, and the right one still works', async (t) => {
  const running = await newServer(t);
  const right = running.server.setupCode ?? assert.fail('no setup code');
  const wrong = [
    secret('setup'),
    `${right.slice(0, -2)}__`,
    // Comparing in constant time needs equal lengths.
    right.slice(0, -1),
    `${right}A`,
    right.slice('setup_'.length),
    right.toUpperCase(),
    'x',
    'x'.repeat(256),
  ];
  await changesNothing(running, async () => {
    const texts = new Set<string>();
    for (const setupCode of wrong) {
      const answer = await createRoom(running, { setupCode });
      refused(answer, badToken('setup-invalid'), setupCode.length.toString());
      texts.add(answer.text);
    }
    // The right code from another machine.
    for (const from of ['192.0.2.7', '::ffff:192.0.2.7', '2001:db8::7', 'fe80::1']) {
      const answer = await createRoom(running, {}, { [FROM]: from });
      refused(answer, badToken('setup-invalid'), from);
      texts.add(answer.text);
    }
    assert.equal(texts.size, 1);
  });
  assert.equal(running.server.setupCode, right);
  ok(await createRoom(running));
});

test('a caller whose address is not known is not on this machine', async (t) => {
  const running = await newServer(t);
  // As Node reports it once the client has gone.
  listening.at(-1)?.prependListener('request', ({ socket }) => {
    Object.defineProperty(socket, 'remoteAddress', { value: undefined, configurable: true });
  });
  refused(await createRoom(running), badToken('setup-invalid'));
});

for (const from of ['127.0.0.1', '::ffff:127.0.0.1', '::1', '127.8.9.10']) {
  test(`a room can be made from ${from}`, async (t) => {
    ok(await createRoom(await newServer(t), {}, { [FROM]: from }));
  });
}

test('there is one room, whatever the setup code', async (t) => {
  const running = await newServer(t);
  const right = running.server.setupCode ?? '';
  ok(await createRoom(running));
  await changesNothing(running, async () => {
    for (const setupCode of [right, secret('setup'), 'x']) {
      refused(await createRoom(running, { setupCode }), invalid(null, 'room-exists'));
      // Another machine learns nothing about the room.
      const away = await createRoom(running, { setupCode }, { [FROM]: '192.0.2.7' });
      refused(away, badToken('setup-invalid'));
    }
  });
});

test('of two rooms at the same moment, one is made', async (t) => {
  const running = await newServer(t);
  const { setupCode } = running.server;
  const body = { setupCode, ownerName: 'sam', settings: SETTINGS };
  const one = { room: running, path: '/v1/room', body };
  const answers = await atOnce([one, one, one]);
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 400, 400]);
  for (const answer of answers.filter(({ status }) => status !== 200)) {
    refused(answer, invalid(null, 'room-exists'));
  }
  assert.equal(events(running).length, 2);
});

test('the server never fills in a setting', async (t) => {
  const running = await newServer(t);
  for (const name of ['retention', 'failMode'] as const) {
    const { [name]: _left, ...settings } = SETTINGS;
    const body = { setupCode: running.server.setupCode, ownerName: 'sam', settings };
    const expected = failureOf(parseRequest('POST /v1/room', body));
    refused(await call(running, 'POST /v1/room', { body: body as never }), expected);
  }
  assert.equal(
    running.store().read((tx) => tx.room()),
    null,
  );
  ok(await createRoom(running));
});

// Members.

test('caps are kept as they were sent', async (t) => {
  const room = await newRoom(t);
  const caps = { toolCallsPerDay: 0, approvalsPerDay: 7 };
  const body = { name: 'ana', role: 'operator', caps } as const;
  const { member } = ok(await call(room, 'POST /v1/members', { token: room.owner.token, body }));
  assert.deepEqual(member.caps, caps);
  assert.deepEqual(memberOf(room, member.id), member);
});

test('a name is used once', async (t) => {
  const room = await newRoom(t);
  await invited(room, 'ana');
  await changesNothing(room, async () => {
    for (const name of ['sam', 'ana']) {
      const body = { name, role: 'viewer' } as const;
      refused(
        await call(room, 'POST /v1/members', { token: room.owner.token, body }),
        invalid('name', 'name-taken'),
      );
    }
  });
});

test('of two members with one name at the same moment, one is added', async (t) => {
  const room = await newRoom(t);
  const body = { name: 'ana', role: 'viewer' } as const;
  const one = { room, path: '/v1/members', token: room.owner.token, body };
  const answers = await atOnce([one, one]);
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 400]);
});

test('invalid content is refused as core says', async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  const bodies = [
    {},
    { name: 'ana' },
    { name: 'Ana', role: 'viewer' },
    { name: 'ana', role: 'admin' },
    { name: 'ana', role: 'viewer', colour: 'grey' },
    [],
    'ana',
  ];
  await changesNothing(room, async () => {
    for (const body of bodies) {
      const expected = failureOf(parseRequest('POST /v1/members', body));
      refused(await call(room, 'POST /v1/members', { token, body: body as never }), expected);
    }
    const query = '?colour=grey';
    const expected = failureOf(parseQuery('POST /v1/members', [['colour', 'grey']]));
    const body = { name: 'ana', role: 'viewer' } as const;
    refused(await call(room, 'POST /v1/members', { token, body, query }), expected, 'query');
  });
});

for (const endpoint of ['POST /v1/members/{id}/invites', 'POST /v1/members/{id}/revoke'] as const) {
  test(`${endpoint}: only for a member of the room`, async (t) => {
    const room = await newRoom(t);
    const { token } = room.owner;
    await changesNothing(room, async () => {
      for (const id of ['m_nobody', '__proto__', 'constructor', 'sam', `${room.owner.id}0`]) {
        refused(await call(room, endpoint, { token, id, body: {} }), noItem, id);
      }
      for (const id of ['a%20b', 'x'.repeat(65), 'm.1']) {
        refusedAs(await call(room, endpoint, { token, id, body: {} }), 'invalidInput', id);
      }
      const { id } = room.owner;
      const extra = { all: true };
      const expected = failureOf(parseRequest(endpoint, extra));
      refused(await call(room, endpoint, { token, id, body: extra as never }), expected);
      const none = failureOf(parseRequest(endpoint, undefined));
      refused(await call(room, endpoint, { token, id }), none, 'no body');
    });
  });
}

// Invites.

test('another invite leaves the earlier ones and the tokens valid', async (t) => {
  const room = await newRoom(t);
  const { id, code: first } = await invited(room, 'ana');
  room.clock.now = new Date(at(60));
  const second = ok(
    await call(room, 'POST /v1/members/{id}/invites', { token: room.owner.token, id, body: {} }),
  );
  assert.match(second.code, INVITE_CODE);
  assert.deepEqual(second, { code: second.code, expiresAt: at(60 + INVITE) });
  assert.notEqual(second.code, first);

  const tokens = [ok(await join_(room, second.code)).token, ok(await join_(room, first)).token];
  tokens.push(ok(await join_(room, await invite(room, id))).token);
  assert.equal(new Set(tokens).size, 3);
  for (const token of tokens) await works(room, token);
});

test('a forgotten member gets no invite', async (t) => {
  const room = await newRoom(t);
  const { id } = await joined(room, 'ana');
  const member: Member = { ...memberOf(room, id), name: 'forgotten-1', state: 'forgotten' };
  room.store().write((tx) => tx.saveMember(member));
  const { token } = room.owner;
  await changesNothing(room, async () => {
    refused(await call(room, 'POST /v1/members/{id}/invites', { token, id, body: {} }), noItem);
  });
});

test('the token of a forgotten member is refused, also when nobody revoked it', async (t) => {
  const room = await newRoom(t);
  const { id, token } = await joined(room, 'ana');
  const member: Member = { ...memberOf(room, id), name: 'forgotten-1', state: 'forgotten' };
  room.store().write((tx) => tx.saveMember(member));
  refused(await call(room, 'GET /v1/status', { token }), badToken('revoked'));
});

test('a forgotten member cannot join with an invite that is left', async (t) => {
  const room = await newRoom(t);
  const ana = await joined(room, 'ana');
  const code = await invite(room, ana.id);
  const member: Member = { ...memberOf(room, ana.id), name: 'forgotten-1', state: 'forgotten' };
  room.store().write((tx) => tx.saveMember(member));
  await changesNothing(room, async () => {
    refused(await join_(room, code), badToken('invite-invalid'));
  });
});

test('joining makes a member active once, and joinedAt stays', async (t) => {
  const room = await newRoom(t);
  const { id, code } = await invited(room, 'ana');
  room.clock.now = new Date(at(HOUR));
  ok(await join_(room, code));
  const first = memberOf(room, id);
  assert.deepEqual([first.state, first.joinedAt], ['active', at(HOUR)]);
  room.clock.now = new Date(at(2 * HOUR));
  ok(await join_(room, await invite(room, id)));
  assert.deepEqual(memberOf(room, id), first);
});

test('an invite lasts 72 hours', async (t) => {
  const room = await newRoom(t);
  const [early, late] = [await invited(room, 'ana'), await invited(room, 'kim')];
  room.clock.now = new Date(at(INVITE - 0.001));
  ok(await join_(room, early.code));
  for (const after of [0, 0.001]) {
    room.clock.now = new Date(at(INVITE + after));
    refused(await join_(room, late.code), badToken('invite-invalid'), `${after} s`);
  }
  assert.equal(memberOf(room, late.id).state, 'invited');
});

test('two joins with one invite at the same moment give one token', async (t) => {
  const room = await newRoom(t);
  const { id, code } = await invited(room, 'ana');
  // A second server on the same file, too: only the store can settle that.
  const other = await started({ file: room.file, clock: () => room.clock.now });
  t.after(() => other.close());
  const second = { port: Number(new URL(other.url).port), answers: room.answers };
  const answers = await atOnce(
    [room, second, room, second].map((one) => ({
      room: one,
      path: '/v1/join',
      body: { inviteCode: code },
    })),
  );
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 401, 401, 401]);
  for (const answer of answers.filter(({ status }) => status !== 200)) {
    refused(answer, badToken('invite-invalid'));
  }
  const { n } =
    room.raw().prepare('select count(*) as n from tokens where member_id = ?').get(id) ?? {};
  assert.equal(n, 1);
});

test('every invite that does not work gets the same answer', async (t) => {
  const room = await newRoom(t);
  const [used, old, cancelled] = [
    await invited(room, 'ana'),
    await invited(room, 'kim'),
    await invited(room, 'zoe'),
  ];
  ok(await join_(room, used.code));
  ok(await revoke(room, cancelled.id));
  room.clock.now = new Date(at(INVITE + 1));
  const codes = { wrong: secret('inv'), short: 'x', used: used.code, old: old.code };
  const seen = new Set<string>();
  for (const [name, code] of Object.entries({ ...codes, cancelled: cancelled.code })) {
    const answer = await join_(room, code);
    refused(answer, badToken('invite-invalid'), name);
    const { date: _date, ...headers } = answer.headers;
    seen.add(JSON.stringify([answer.status, headers, answer.text]));
  }
  assert.equal(seen.size, 1);
});

test('nobody joins before there is a room', async (t) => {
  refused(await join_(await newServer(t), secret('inv')), badToken('invite-invalid'));
});

test('every byte of a code is random', async (t) => {
  const room = await newRoom(t);
  const codes: Buffer[] = [];
  for (let made = 0; made < 8; made += 1) {
    const code = await invite(room, room.owner.id);
    codes.push(Buffer.from(code.slice('inv_'.length), 'base64url'));
  }
  for (let index = 0; index < 32; index += 1) {
    assert.ok(new Set(codes.map((code) => code[index])).size > 1, `byte ${index}`);
  }
});

// Revoking. What it does to leases is in http-revoke.test.ts.

const tokensOf = async (room: Room, person: Person) => [
  person.token,
  ok(await join_(room, await invite(room, person.id))).token,
];

test('revoking cancels every token and unused invite of that member only', async (t: TestContext) => {
  const room = await newRoom(t);
  const [ana, kim] = [await joined(room, 'ana'), await joined(room, 'kim')];
  const tokens = await tokensOf(room, ana);
  const codes = [await invite(room, ana.id), await invite(room, ana.id)];
  const kims = await invite(room, kim.id);

  assert.deepEqual(ok(await revoke(room, ana.id)), { tokensRevoked: 2 });
  for (const token of tokens) {
    refused(await call(room, 'GET /v1/goal', { token }), badToken('revoked'));
  }
  for (const code of codes) refused(await join_(room, code), badToken('invite-invalid'));
  await works(room, kim.token);
  ok(await join_(room, kims));

  // Still a member (D-111), who can come back.
  assert.equal(memberOf(room, ana.id).state, 'active');
  assert.deepEqual(ok(await revoke(room, ana.id)), { tokensRevoked: 0 });
  await works(room, ok(await join_(room, await invite(room, ana.id))).token);
  refused(await call(room, 'GET /v1/goal', { token: ana.token }), badToken('revoked'));
});

test('revoking someone who has not joined cancels their invite', async (t) => {
  const room = await newRoom(t);
  const { id, code } = await invited(room, 'ana');
  assert.deepEqual(ok(await revoke(room, id)), { tokensRevoked: 0 });
  refused(await join_(room, code), badToken('invite-invalid'));
  assert.equal(memberOf(room, id).state, 'invited');
});
