/** KC-111. The token of a request: missing, malformed, unknown, expired, revoked. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { at, row } from './helpers.ts';
import {
  type Answer,
  badToken,
  call,
  joined,
  newRoom,
  newServer,
  notYet,
  ok,
  probe,
  raw,
  refused,
  revoke,
  secret,
  works,
} from './http-helpers.ts';

const withHeader = (room: Parameters<typeof probe>[0], Authorization: string | undefined) =>
  call(room, 'GET /v1/brief', { headers: { Authorization } });

/** Everything about an answer except the time it was sent. */
function whole({ status, headers, text }: Answer): string {
  const { date: _date, ...rest } = headers;
  return JSON.stringify([status, rest, text]);
}

test('a missing or malformed header is a missing token', async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  const seen = new Set<string>();
  const headers = [
    undefined,
    '',
    'Bearer',
    token,
    `Basic ${token}`,
    `Bearer ${token} ${token}`,
    `Bearer ${token},`,
    `Bearer: ${token}`,
    `Token Bearer ${token}`,
    // Not one of our tokens.
    `Bearer ${token.slice('kc_'.length)}`,
    `Bearer ${token.replace('kc_', 'KC_')}`,
    `Bearer ${secret('inv')}`,
    'Bearer kc_',
  ];
  for (const header of headers) {
    const answer = await withHeader(room, header);
    refused(answer, badToken('missing'), header?.replaceAll(token, '<token>'));
    seen.add(whole(answer));
  }
  assert.equal(seen.size, 1);
  const running = await newServer(t);
  for (const header of [undefined, 'Basic abc', 'Bearer abc']) {
    refused(await withHeader(running, header), badToken('missing'), 'without a room');
  }
  // Only the header counts.
  const query = `?token=${token}`;
  refused(await call(room, 'GET /v1/goal', { query }), badToken('missing'));
});

test('the case of the scheme does not matter', async (t) => {
  const room = await newRoom(t);
  for (const scheme of ['bearer', 'BEARER']) {
    refused(await withHeader(room, `${scheme} ${room.owner.token}`), notYet, scheme);
  }
});

test('a token that the room never gave out is unknown', async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  const last = token.endsWith('A') ? 'E' : 'A';
  const seen = new Set<string>();
  for (const wrong of [secret('kc'), secret('kc', 'z'), token.slice(0, -1) + last]) {
    const answer = await probe(room, wrong);
    refused(answer, badToken('unknown'));
    seen.add(whole(answer));
  }
  assert.equal(seen.size, 1);
});

test('without a room every token is unknown', async (t) => {
  const running = await newServer(t);
  refused(await probe(running, secret('kc')), badToken('unknown'));
  const body = { name: 'ana', role: 'viewer' } as const;
  refused(
    await call(running, 'POST /v1/members', { token: secret('kc'), body }),
    badToken('unknown'),
  );
});

test("another room's token is unknown", async (t) => {
  const [here, there] = [await newRoom(t), await newRoom(t)];
  refused(await probe(here, there.owner.token), badToken('unknown'));
});

test('a token with an end time works until then', async (t) => {
  const room = await newRoom(t);
  const ana = await joined(room, 'ana');
  assert.equal(row(room.raw(), 'tokens', `member_id = '${ana.id}'`)['expires_at'], null);
  room.clock.now = new Date(at(10 * 365 * 86_400));
  await works(room, ana.token);

  const end = at(11 * 365 * 86_400);
  room.raw().prepare('update tokens set expires_at = ? where member_id = ?').run(end, ana.id);
  room.clock.now = new Date(Date.parse(end) - 1);
  await works(room, ana.token);
  for (const after of [0, 1]) {
    room.clock.now = new Date(Date.parse(end) + after);
    refused(await probe(room, ana.token), badToken('expired'), `${after} ms`);
  }
  await works(room, room.owner.token);
});

test('each member has their own token, and one can be revoked', async (t) => {
  const room = await newRoom(t);
  const [ana, kim] = [await joined(room, 'ana'), await joined(room, 'kim')];
  ok(await revoke(room, ana.id));
  refused(await probe(room, ana.token), badToken('revoked'));
  await works(room, kim.token);
});

test('open endpoints do not look at a token', async (t) => {
  const running = await newServer(t);
  for (const Authorization of ['nonsense', `Bearer ${secret('kc')}`]) {
    ok(await call(running, 'GET /v1/health', { headers: { Authorization } }));
  }
  ok((await raw(running, { method: 'GET', path: '/v1/health', token: secret('kc') })) as never);
});
