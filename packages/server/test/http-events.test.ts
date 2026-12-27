/** KC-111. What each request records, and who the log says did it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { EventKind, RoomEvent } from '@koalacode/core';

import { at } from './helpers.ts';
import {
  badToken,
  call,
  createRoom,
  events,
  invite,
  join_,
  newRoom,
  newServer,
  ok,
  type Running,
  refused,
  revoke,
  secret,
} from './http-helpers.ts';

const HEADERS = {
  'Koala-Client': 'dashboard',
  'Koala-Correlation': 'c_1',
  // A person has no model, whatever a client says.
  'Koala-Model': 'some-model',
};

/** An event without its id, hashes and time, which `events` and this check. */
function told({ event_id, prev_hash: _prev, hash: _hash, ...rest }: RoomEvent) {
  assert.match(event_id, /^[\w-]{1,64}$/);
  return rest;
}

/** What an event has to say when `id` acted, with the headers above. */
const by = (id: string, kind: EventKind, data: object, over: object = {}) => ({
  actor_id: `human:${id}`,
  on_behalf_of: `human:${id}`,
  causation_id: null,
  correlation_id: 'c_1',
  client: 'dashboard',
  model: 'unknown',
  channel: 'shared',
  ts: at(0),
  kind,
  data,
  ...over,
});

/** The events that `work` adds. */
async function added(room: Running, work: () => Promise<unknown>) {
  const before = events(room).length;
  await work();
  return events(room).slice(before);
}

test('each request records who did what', async (t) => {
  const running = await newServer(t);
  const made = ok(await createRoom(running, {}, { ...HEADERS, 'Koala-Causation': 'e_none' }));
  const sam = made.member.id;
  assert.deepEqual(events(running).map(told), [
    by(sam, 'room.created', { roomId: made.room.id }),
    by(sam, 'member.joined', { memberId: sam, role: 'owner' }),
  ]);
  const { token } = made;
  const room = Object.assign(running, { owner: { id: sam, token } });

  const body = { name: 'ana', role: 'viewer' } as const;
  let ana = '';
  let code = '';
  const invitedEvents = await added(room, async () => {
    const answer = ok(await call(room, 'POST /v1/members', { token, body, headers: HEADERS }));
    ana = answer.member.id;
    code = answer.invite.code;
  });
  assert.deepEqual(invitedEvents.map(told), [
    by(sam, 'member.invited', { memberId: ana, role: 'viewer' }),
  ]);

  room.clock.now = new Date(at(5));
  const joinedEvents = await added(room, () => join_(room, code, HEADERS));
  const joinedEvent = by(ana, 'member.joined', { memberId: ana, role: 'viewer' }, { ts: at(5) });
  assert.deepEqual(joinedEvents.map(told), [joinedEvent]);

  const again = await added(room, async () => {
    const id = ana;
    const answer = await call(room, 'POST /v1/members/{id}/invites', {
      token,
      id,
      body: {},
      headers: HEADERS,
    });
    // A second computer shows in the log too.
    ok(await join_(room, ok(answer).code, HEADERS));
  });
  assert.deepEqual(again.map(told), [
    by(sam, 'member.invited', { memberId: ana, role: 'viewer' }, { ts: at(5) }),
    joinedEvent,
  ]);

  const options = { token, id: ana, body: {}, headers: HEADERS };
  const last = await added(room, () => call(room, 'POST /v1/members/{id}/revoke', options));
  assert.deepEqual(last.map(told), [
    by(sam, 'member.revoked', { memberId: ana, tokensRevoked: 2 }, { ts: at(5) }),
  ]);
});

test('correlation and causation come from the headers, if they can be true', async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  const known = events(room)[0]?.event_id ?? '';
  const cases = [
    [{}, 'unknown', null],
    [{ 'Koala-Correlation': 'c_2', 'Koala-Causation': known }, 'c_2', known],
    [{ 'Koala-Causation': 'e_nothing' }, 'unknown', null],
    [{ 'Koala-Causation': '__proto__' }, 'unknown', null],
  ] as const;
  for (const [index, [headers, correlation, causation]] of cases.entries()) {
    const body = { name: `m-${index}`, role: 'viewer' } as const;
    let code = '';
    const recorded = await added(room, async () => {
      code = ok(await call(room, 'POST /v1/members', { token, body, headers })).invite.code;
      ok(await join_(room, code, headers));
    });
    assert.equal(recorded.length, 2);
    for (const { correlation_id, causation_id, client } of recorded) {
      assert.deepEqual([correlation_id, causation_id, client], [correlation, causation, 'cli']);
    }
  }
});

test('a refused request records nothing', async (t) => {
  const room = await newRoom(t);
  const { token, id } = room.owner;
  const recorded = await added(room, async () => {
    refused(await join_(room, secret('inv')), badToken('invite-invalid'));
    await createRoom(room);
    await call(room, 'POST /v1/members', { token, body: { name: 'sam', role: 'viewer' } });
    await call(room, 'POST /v1/members', { body: { name: 'ana', role: 'viewer' } });
    await revoke(room, 'm_nobody');
    await revoke(room, id);
  });
  assert.deepEqual(recorded, []);
});

test('the log goes on in order when the clock goes back', async (t) => {
  const room = await newRoom(t);
  room.clock.now = new Date(at(60));
  const code = await invite(room, room.owner.id);
  room.clock.now = new Date(at(-3600));
  ok(await join_(room, code));
  assert.deepEqual(
    events(room).map(({ ts }) => ts),
    [at(0), at(0), at(60), at(60)],
  );
});
