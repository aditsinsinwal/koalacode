/** KC-111. KC-114. Revoking: the last owner, and the leases and sessions of the member. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Lease } from '@koalacode/core';

import { at, dump, lease } from './helpers.ts';
import {
  atOnce,
  badToken,
  events,
  invalid,
  invited,
  joined,
  newRoom,
  ok,
  probe,
  type Room,
  refused,
  revoke,
  works,
} from './http-helpers.ts';

/** An owner tries to revoke themselves and is refused, and nothing changes. */
async function staysOwner(room: Room, hint: string) {
  const before = dump(room.raw());
  refused(await revoke(room, room.owner.id), invalid(null, 'last-owner'), hint);
  assert.deepEqual(dump(room.raw()), before, hint);
  await works(room, room.owner.token);
}

test('an owner can revoke themselves only when another owner can still get in', async (t) => {
  const room = await newRoom(t);
  await staysOwner(room, 'alone');
  await joined(room, 'kim', 'operator');
  await staysOwner(room, 'with an operator');
  await invited(room, 'zoe', 'owner');
  await staysOwner(room, 'with an owner who has not joined');

  const ana = await joined(room, 'ana', 'owner');
  const expire = (when: string | null) =>
    room.raw().prepare('update tokens set expires_at = ? where member_id = ?').run(when, ana.id);
  expire(at(-1));
  await staysOwner(room, 'with an owner whose token has expired');
  expire(at(60));
  assert.deepEqual(ok(await revoke(room, room.owner.id)), { tokensRevoked: 1 });
  refused(await probe(room, room.owner.token), badToken('revoked'));
  await works(room, ana.token);
});

test('an owner whose tokens were revoked does not count as another owner', async (t) => {
  const room = await newRoom(t);
  const ana = await joined(room, 'ana', 'owner');
  ok(await revoke(room, ana.id));
  await staysOwner(room, 'with a revoked owner');
});

test('two owners who revoke each other at the same moment leave one', async (t) => {
  const room = await newRoom(t);
  const ana = await joined(room, 'ana', 'owner');
  const one = (id: string, token: string) => ({
    room,
    path: `/v1/members/${id}/revoke`,
    token,
    body: {},
  });
  const answers = await atOnce([one(ana.id, room.owner.token), one(room.owner.id, ana.token)]);
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 401]);
});

test("revoking ends the member's leases and those kept for them, and no others", async (t) => {
  const room = await newRoom(t);
  const [ana, kim] = [await joined(room, 'ana'), await joined(room, 'kim')];
  const held = (id: string, person: { id: string }, fence: number, over: Partial<Lease> = {}) =>
    lease(id, fence, [`src/${id}/**`, `docs/${id}.md`], {
      holder: `agent:codex:s_${person.id}`,
      memberId: person.id,
      ...over,
    });
  const pendingFor = (person: { id: string }): Partial<Lease> => ({
    state: 'pending',
    reservedFor: person.id,
  });
  const gone = [
    held('l_1', ana, 1),
    held('l_3', ana, 3, pendingFor(ana)),
    // Kim handed this one to Ana.
    held('l_4', kim, 4, pendingFor(ana)),
  ];
  const kept = [held('l_2', kim, 2), held('l_5', kim, 5, pendingFor(kim))];
  room.store().write((tx) => {
    for (const { id } of [ana, kim]) {
      tx.addSession({ sessionId: `s_${id}`, client: 'codex', memberId: id, ended: false });
    }
    tx.applyLeases({ changed: [...gone, ...kept], ended: [], lastFence: 5 });
  });
  const before = events(room).length;

  assert.deepEqual(ok(await revoke(room, ana.id)), { tokensRevoked: 1 });
  const table = room.store().read((tx) => tx.leaseTable());
  assert.deepEqual([table.leases, table.lastFence], [kept, 5]);

  const recorded = events(room).slice(before);
  const released = recorded.filter(({ kind }) => kind === 'lease.released');
  assert.deepEqual(
    released
      .map(({ data }) => data)
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    gone.map(({ id, globs, fence, expiresAt }) => ({ leaseId: id, globs, fence, expiresAt })),
  );
  assert.deepEqual(
    recorded.filter(({ kind }) => kind !== 'lease.released').map(({ kind, data }) => [kind, data]),
    [
      ['session.ended', { sessionId: `s_${ana.id}` }],
      ['member.revoked', { memberId: ana.id, tokensRevoked: 1 }],
    ],
  );
  for (const { kind, actor_id, on_behalf_of } of recorded) {
    // The session is the actor of its end (D-114).
    if (kind === 'session.ended') continue;
    assert.deepEqual(
      [actor_id, on_behalf_of],
      [`human:${room.owner.id}`, `human:${room.owner.id}`],
    );
  }
});
