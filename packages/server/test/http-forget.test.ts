/** KC-121. Forgetting a member: what goes, what stays, and that they can't get in again (D-130). */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';

import { accept, act, as, claim, did, handOff, kinds, newTeam, nudge } from './decide-helpers.ts';
import { at, dump } from './helpers.ts';
import {
  badToken,
  call,
  events,
  invalid,
  invite,
  invited,
  join_,
  joined,
  newRoom,
  noItem,
  ok,
  probe,
  type Room,
  refused,
  revoke,
  works,
} from './http-helpers.ts';

const WORD = 'wombat-secret-plan';

const forget = (room: Room, id: string, token = room.owner.token) =>
  call(room, 'POST /v1/members/{id}/forget', { token, id, body: {} });

const items = (room: Room) =>
  room.store().read(({ memory }) => ({
    goal: memory.goal()?.text ?? null,
    decisions: memory.decisions().map(({ title }) => title),
    tasks: memory.tasks().map(({ title }) => title),
    handoffs: memory.handoffs().map(({ onBehalfOf }) => onBehalfOf),
    nudges: memory.nudges().map(({ onBehalfOf }) => onBehalfOf),
  }));

/** Ana and ben each write one of everything, to each other. Ana's says `WORD`. */
async function written(t: TestContext) {
  const room = await newTeam(t);
  const { ana, ben } = room;
  for (const [person, other, text] of [
    [ben, ana, 'ben'],
    [ana, ben, WORD],
  ] as const) {
    await did(room, person, 'POST /v1/decisions', { body: { title: text, text } });
    await did(room, person, 'POST /v1/tasks', { body: { title: text, text, globs: ['a/**'] } });
    ok(await handOff(room, person, other, { done: text }));
    ok(await nudge(room, person, other, { text }));
  }
  await did(room, ana, 'PUT /v1/goal', { body: { text: WORD } });
  return room;
}

test("forgetting deletes all that the member wrote, and nothing of anyone else's", async (t) => {
  const room = await written(t);
  const { ana, ben } = room;
  const before = events(room).length;
  const member = ok(await forget(room, ana.id));
  assert.deepEqual(member, {
    id: ana.id,
    name: 'forgotten-1',
    role: 'contributor',
    state: 'forgotten',
    caps: { toolCallsPerDay: null, approvalsPerDay: null },
    joinedAt: at(0),
  });
  const bens = `human:${ben.id}`;
  assert.deepEqual(items(room), {
    goal: null,
    decisions: ['ben'],
    tasks: ['ben'],
    handoffs: [bens],
    nudges: [bens],
  });
  const last = events(room).slice(before).at(-1);
  assert.deepEqual(
    [last?.kind, last?.data, last?.actor_id],
    ['member.forgotten', { memberId: ana.id, itemsDeleted: 5 }, `human:${room.owner.id}`],
  );
  const listed = await did(room, room.owner, 'GET /v1/members');
  assert.deepEqual(
    listed.items.map(({ name, state }) => [name, state]),
    [
      ['sam', 'active'],
      ['forgotten-1', 'forgotten'],
      ['ben', 'active'],
      ['kim', 'active'],
    ],
  );
});

test("a goal that someone else set stays, and so does a task that is only the member's to do", async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  await did(room, ana, 'PUT /v1/goal', { body: { text: 'First.' } });
  await did(room, ben, 'PUT /v1/goal', { body: { text: 'Second.' } });
  const body = { title: 'Theirs', text: 'x', assigneeId: ana.id };
  await did(room, ben, 'POST /v1/tasks', { body });
  ok(await forget(room, ana.id));
  const { goal, tasks } = items(room);
  assert.deepEqual([goal, tasks], ['Second.', ['Theirs']]);
});

test("a decision that the member replaced doesn't count again", async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const decided = async (person: typeof ana, title: string, supersedes?: string) => {
    const body = { title, text: title, ...(supersedes === undefined ? {} : { supersedes }) };
    return (await did(room, person, 'POST /v1/decisions', { body })).id;
  };
  const old = await decided(ben, 'Use tabs');
  const next = await decided(ana, WORD, old);
  // Hers alone, so nothing of these has to stay.
  await decided(ana, 'hers 2', await decided(ana, 'hers 1'));
  const chain = await decided(ben, 'First');
  const middle = await decided(ana, WORD, chain);
  await decided(ben, 'Last', middle);

  ok(await forget(room, ana.id));
  const { items } = await did(room, owner, 'GET /v1/decisions');
  assert.deepEqual(
    items.map(({ id, title, supersedes }) => [title, supersedes, id === next || id === middle]),
    [
      ['Last', middle, false],
      ['Deleted decision', chain, true],
      ['First', null, false],
      ['Deleted decision', old, true],
      ['Use tabs', null, false],
    ],
  );
  assert.equal(events(room).at(-1)?.kind, 'member.forgotten');
  assert.deepEqual(events(room).at(-1)?.data, { memberId: ana.id, itemsDeleted: 4 });
  const { text } = await did(room, owner, 'GET /v1/brief');
  assert.match(text, /Deleted decision/);
  assert.match(text, /Last/);
  assert.doesNotMatch(text, /Use tabs|First|hers|wombat/);
});

test('a handoff that was accepted goes too', async (t) => {
  const room = await newTeam(t);
  const { id } = ok(await handOff(room, room.ana, room.ben));
  ok(await accept(room, room.ben, id));
  ok(await forget(room, room.ana.id));
  assert.deepEqual(items(room).handoffs, []);
});

test('what was deleted is nowhere in the files once the answer is there', async (t) => {
  const room = await written(t);
  const folder = dirname(room.file);
  const holding = () =>
    readdirSync(folder).filter((name) => readFileSync(join(folder, name)).includes(WORD));
  assert.ok(holding().length > 0);
  ok(await forget(room, room.ana.id));
  assert.deepEqual(holding(), []);
  assert.equal(statSync(join(folder, `${basename(room.file)}-wal`)).size, 0);
});

test('it ends their access, sessions and claims, as a revoke does', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  ok(await claim(room, ana, as('s_ana'), ['src/**']));
  const unused = await invite(room, ana.id);
  const before = events(room).length;
  ok(await forget(room, ana.id));
  refused(await probe(room, ana.token), badToken('revoked'));
  refused(await join_(room, unused), badToken('invite-invalid'));
  assert.deepEqual(kinds(events(room).slice(before)), [
    'lease.released',
    'session.ended',
    'session.ended',
    'session.ended',
    'member.revoked',
    'member.forgotten',
  ]);
  assert.deepEqual(
    room.store().read((tx) => tx.leaseTable().leases),
    [],
  );
});

test('someone who never joined can be forgotten, and their invite no longer works', async (t) => {
  const room = await newRoom(t);
  const { id, code } = await invited(room, 'zoe');
  assert.equal(ok(await forget(room, id)).joinedAt, null);
  refused(await join_(room, code), badToken('invite-invalid'));
});

test('a forgotten member can be neither forgotten again nor changed, and nothing changes', async (t) => {
  const room = await newTeam(t);
  const { id } = room.ana;
  ok(await forget(room, id));
  const before = dump(room.raw());
  refused(await forget(room, id), noItem);
  refused(await forget(room, 'm_nobody'), noItem);
  refused(await revoke(room, id), noItem);
  refused(await act(room, room.owner, 'POST /v1/members/{id}/invites', { id, body: {} }), noItem);
  assert.deepEqual(dump(room.raw()), before);
});

test('every tombstone has a name of its own, and the old name is free', async (t) => {
  const room = await newRoom(t);
  const taken = await joined(room, 'forgotten-2');
  const names: string[] = [];
  for (let round = 0; round < 3; round += 1) {
    names.push(ok(await forget(room, (await joined(room, 'ana')).id)).name);
  }
  assert.deepEqual(names, ['forgotten-1', 'forgotten-3', 'forgotten-4']);
  await works(room, taken.token);
});

test('an owner can forget themselves only when another owner can still get in', async (t) => {
  const room = await newRoom(t);
  const { owner } = room;
  const stays = async (hint: string) => {
    const before = dump(room.raw());
    refused(await forget(room, owner.id), invalid(null, 'last-owner'), hint);
    assert.deepEqual(dump(room.raw()), before, hint);
  };
  await stays('alone');
  ok(await forget(room, (await joined(room, 'kim', 'owner')).id));
  await stays('with an owner who was forgotten');
  refused(await revoke(room, owner.id), invalid(null, 'last-owner'));
  const ana = await joined(room, 'ana', 'owner');
  assert.equal(ok(await forget(room, owner.id)).state, 'forgotten');
  refused(await probe(room, owner.token), badToken('revoked'));
  await works(room, ana.token);
});
