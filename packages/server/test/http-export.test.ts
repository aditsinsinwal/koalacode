/** KC-121. The export: everything in the room, that it checks out, and what it never holds (D-130). */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { verifyLog } from '@koalacode/core';

import {
  addApprovals,
  approval,
  as,
  claim,
  deletion,
  did,
  handOff,
  moveTo,
  newTeam,
  nudge,
} from './decide-helpers.ts';
import { at, dump, event, SETTINGS } from './helpers.ts';
import { invite, newRoom } from './http-helpers.ts';
import { DAY, days, FOREVER, keep, logOf, pruneAll } from './prune-helpers.ts';

test('the export holds everything, the private items too, oldest first', async (t) => {
  const room = await newTeam(t);
  const { owner, ana, ben } = room;
  await did(room, ana, 'PUT /v1/goal', { body: { text: 'Ship it.' } });
  for (const title of ['one', 'two']) {
    await did(room, ana, 'POST /v1/decisions', { body: { title, text: 'x' } });
    await did(room, ana, 'POST /v1/tasks', { body: { title, text: 'x' } });
    await handOff(room, ana, ben, { done: title, channel: 'private' });
    await nudge(room, ana, ben, { text: title });
  }
  await claim(room, ana, as('s_quiet'), ['src/**']);
  addApprovals(room, approval('a_1', ana, deletion()), approval('a_2', ben, deletion()));

  const all = await did(room, owner, 'GET /v1/export');
  assert.deepEqual(Object.keys(all), [
    ...['format', 'exportedAt', 'room', 'settings', 'members', 'events', 'checkpoints'],
    ...['checkpointPublicKey', 'goals', 'decisions', 'tasks', 'handoffs', 'nudges', 'approvals'],
    'leases',
  ]);
  assert.deepEqual([all.format, all.exportedAt], ['koalacode-export-1', at(0)]);
  assert.deepEqual([all.room.name, all.settings], [SETTINGS.roomName, SETTINGS]);
  assert.deepEqual(
    all.members.map(({ name }) => name),
    ['sam', 'ana', 'ben', 'kim'],
  );
  assert.deepEqual(all.events, logOf(room.store()));
  assert.ok(all.events.some(({ channel }) => channel === 'private'));
  assert.deepEqual(
    all.goals.map(({ text }) => text),
    ['Ship it.'],
  );
  const order = ['one', 'two'];
  assert.deepEqual(
    all.decisions.map(({ title }) => title),
    order,
  );
  assert.deepEqual(
    all.tasks.map(({ title }) => title),
    order,
  );
  assert.deepEqual(
    all.handoffs.map(({ done }) => done),
    order,
  );
  assert.deepEqual(
    all.nudges.map(({ text }) => text),
    order,
  );
  assert.deepEqual(
    all.approvals.map(({ id }) => id),
    ['a_1', 'a_2'],
  );
  assert.deepEqual(
    all.leases.map(({ globs }) => globs),
    [['src/**']],
  );
});

test('an empty room has no goal, no checkpoint and no key, and exporting changes nothing', async (t) => {
  const room = await newRoom(t);
  const before = dump(room.raw());
  const all = await did(room, room.owner, 'GET /v1/export');
  assert.deepEqual([all.goals, all.checkpoints, all.checkpointPublicKey], [[], [], null]);
  assert.deepEqual(dump(room.raw()), before);
});

test('a log longer than one read is whole, and checks out with its checkpoints after a prune', async (t) => {
  const room = await newRoom(t);
  const add = (from: number, count: number) =>
    room.store().write((tx) => {
      const by = {
        actor_id: `human:${room.owner.id}`,
        on_behalf_of: `human:${room.owner.id}`,
      } as const;
      for (let n = 0; n < count; n += 1) tx.append(event(`e_${from + n}`, by));
    });
  add(0, 50);
  keep(room.store(), { events: days(7), content: FOREVER });
  moveTo(room, 8 * DAY);
  pruneAll(room.store());
  // With the prune's own event, exactly two reads.
  add(50, 1_999);
  const all = await did(room, room.owner, 'GET /v1/export');
  assert.equal(all.events.length, 2_000);
  assert.equal(all.checkpoints.length, 1);
  const { events, checkpoints, checkpointPublicKey: publicKey } = all;
  assert.equal(verifyLog({ events, checkpoints, publicKey }).ok, true);
  assert.equal(verifyLog({ events: events.slice(1), checkpoints, publicKey }).ok, false);
});

test('approvals and claims that ran out are not shown as if they still counted', async (t) => {
  const room = await newTeam(t);
  await claim(room, room.ana, as('s_ana'), ['src/**']);
  addApprovals(room, approval('a_1', room.ana, deletion()));
  moveTo(room, 3 * DAY);
  const { approvals, leases } = await did(room, room.owner, 'GET /v1/export');
  assert.deepEqual([approvals.map(({ state }) => state), leases], [['expired'], []]);
});

test('it holds no token, invite, hash of one, salt or private key', async (t) => {
  const room = await newTeam(t);
  await invite(room, room.kim.id);
  // The first session makes the salt.
  const body = {
    sessionId: 's_new',
    client: 'codex',
    model: 'unknown',
    worktree: null,
    branch: null,
  };
  await did(room, room.ana, 'POST /v1/sessions', { body: body as never });
  keep(room.store(), { events: days(7), content: FOREVER });
  moveTo(room, 8 * DAY);
  pruneAll(room.store());
  assert.notEqual(
    room.store().read((tx) => tx.key('member_salt')),
    null,
  );
  const text = JSON.stringify(await did(room, room.owner, 'GET /v1/export'));
  const secrets = [
    'select hash as value from tokens',
    'select hash as value from invites',
    'select value from keys',
  ]
    .flatMap((sql) => room.raw().prepare(sql).all())
    .map(({ value }) => String(value));
  assert.ok(secrets.length >= 6, String(secrets.length));
  for (const value of [...secrets, room.owner.token, room.ana.token]) {
    assert.ok(!text.includes(value));
  }
});
