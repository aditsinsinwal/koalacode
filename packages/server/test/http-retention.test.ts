/** KC-120. What members see after a prune, and that nobody sees the private key (D-121, 4, 8 and 9). */
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';

import { ENDPOINTS, type Endpoint, ROLES } from '@koalacode/core';

import {
  act,
  addApprovals,
  allowed,
  allRefused,
  approval,
  as,
  claim,
  DELETE,
  decide,
  deletion,
  denied,
  did,
  fate,
  handOff,
  moveTo,
  newTeam,
  noApproval,
  nudge,
  report,
  send,
  type Team,
} from './decide-helpers.ts';
import { at, connect, storeError } from './helpers.ts';
import { call, noItem, ok, type Person, refused, until } from './http-helpers.ts';
import {
  checkpointsOf,
  DAY,
  days,
  FOREVER,
  isSound,
  keep,
  logOf,
  pruneAll,
} from './prune-helpers.ts';

const WEEK = { events: days(7), content: days(7) };

/** Everything in the room is older than it may be, and is gone but for the members and the goal. */
async function afterPrune(t: TestContext): Promise<Team> {
  const room = await newTeam(t);
  const { ana, ben } = room;
  keep(room.store(), WEEK);
  await did(room, ana, 'PUT /v1/goal', { body: { text: 'Ship it.' } });
  ok(await handOff(room, ana, ben, { channel: 'private' }));
  ok(await nudge(room, ana, ben));
  moveTo(room, 20 * DAY);
  pruneAll(room.store());
  return room;
}

test('every role gets a brief right after everything older went', async (t) => {
  const room = await afterPrune(t);
  const people: Record<(typeof ROLES)[number], Person> = {
    ...{ owner: room.owner, contributor: room.ana, viewer: room.kim },
    operator: room.owner,
  };
  // An operator who is there without an event that they could see instead.
  room.store().write((tx) => {
    tx.saveMember({ ...(tx.member(room.ben.id) ?? assert.fail()), role: 'operator' });
  });
  people.operator = room.ben;
  const [pruned = assert.fail(), ...more] = logOf(room.store());
  assert.deepEqual(more, []);
  for (const role of ROLES) {
    const brief = await did(room, people[role], 'GET /v1/brief');
    assert.deepEqual([brief.kind, brief.cursor], ['full', pruned.event_id], role);
    const query = `?since=${brief.cursor}`;
    const delta = await did(room, people[role], 'GET /v1/brief', { query });
    assert.deepEqual([delta.kind, delta.text], ['delta', ''], role);
  }
});

test('a `since` whose event is gone gives a full brief, like one that is unknown', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  keep(room.store(), WEEK);
  const { cursor } = await did(room, ana, 'GET /v1/brief');
  moveTo(room, 20 * DAY);
  pruneAll(room.store());
  const brief = (since: string) => did(room, ana, 'GET /v1/brief', { query: `?since=${since}` });
  const gone = await brief(cursor);
  assert.equal(gone.kind, 'full');
  assert.deepEqual(gone, await brief('e_none'));
});

test('an `after` whose event is gone is notFound, and the log can be read from its start', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  keep(room.store(), WEEK);
  const { items: before } = await did(room, ana, 'GET /v1/events');
  moveTo(room, 20 * DAY);
  pruneAll(room.store());
  const after = `?after=${before.at(-1)?.event_id ?? assert.fail()}`;
  await allRefused(room, [
    ['gone', () => act(room, ana, 'GET /v1/events', { query: after }), noItem],
  ]);
  const { items, more } = await did(room, ana, 'GET /v1/events');
  assert.deepEqual([items, more], [logOf(room.store()), false]);
});

test('an item that is kept still names one that is gone, and a new one can not', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  keep(room.store(), { events: FOREVER, content: days(7) });
  const words = { title: 'x', text: 'y' };
  const decision = await did(room, ana, 'POST /v1/decisions', { body: words });
  const task = await did(room, ana, 'POST /v1/tasks', { body: words });
  moveTo(room, 5 * DAY);
  const [supersedes, taskId] = [decision.id, task.id];
  const newer = await did(room, ana, 'POST /v1/decisions', { body: { ...words, supersedes } });
  const handoff = ok(await handOff(room, ana, ben, { taskId }));
  const lease = ok(await claim(room, ana, as('s_ana'), ['src/**'], { taskId }));
  assert.equal(lease.taskId, taskId);
  moveTo(room, 8 * DAY);
  pruneAll(room.store());

  assert.deepEqual((await did(room, ben, 'GET /v1/decisions')).items, [newer]);
  assert.equal(newer.supersedes, supersedes);
  assert.deepEqual((await did(room, ben, 'GET /v1/tasks')).items, []);
  assert.deepEqual((await did(room, ben, 'GET /v1/handoffs')).items, [handoff]);
  assert.equal(handoff.taskId, taskId);
  ok(await act(room, ben, 'GET /v1/brief'));

  await allRefused(room, [
    [
      'a decision',
      () => act(room, ana, 'POST /v1/decisions', { body: { ...words, supersedes } }),
      noItem,
    ],
    ['a handoff', () => handOff(room, ana, ben, { taskId }), noItem],
    ['a claim', () => claim(room, ana, as('s_ana'), ['docs/**'], { taskId }), noItem],
    [
      'a change',
      () => act(room, ana, 'PATCH /v1/tasks/{id}', { id: taskId, body: { state: 'done' } }),
      noItem,
    ],
  ]);
  // The handoff can still be accepted.
  ok(await act(room, ben, 'POST /v1/handoffs/{id}/accept', { id: handoff.id, body: {} }));
});

test('an approval that was used a short time ago still serves its call', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  keep(room.store(), { events: days(1), content: days(1) });
  const start = 5 * DAY;
  const times = { requestedAt: at(start), expiresAt: at(start + 3600) };
  addApprovals(
    room,
    approval('p_old', ana, deletion(), { expiresAt: at(3600), state: 'denied' }),
    approval('p_new', ana, deletion(), times),
  );
  moveTo(room, start + 1);
  allowed(await decide(room, ana, DELETE), 'p_new');
  moveTo(room, start + 60);
  pruneAll(room.store());
  assert.deepEqual(
    room.store().read((tx) => tx.approvals().map(({ approval: { id } }) => id)),
    ['p_new'],
  );
  assert.deepEqual(fate(room, 'p_new'), ['used', 'call_1']);
  allowed(await decide(room, ana, DELETE), 'p_new');
  denied(await decide(room, ana, { ...DELETE, callId: 'c_2' }), noApproval('used', 'c_2'));
});

test('a call that waits for its approval can still get it', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  keep(room.store(), { events: days(1), content: days(1) });
  moveTo(room, 5 * DAY);
  denied(await decide(room, ana, DELETE), noApproval('none'));
  const { id } = await did(room, ana, 'POST /v1/approvals', { body: { callId: 'call_1' } });
  moveTo(room, 5 * DAY + 60);
  pruneAll(room.store());
  await did(room, owner, 'POST /v1/approvals/{id}/decision', {
    id,
    body: { decision: 'approved' },
  });
  allowed(await decide(room, ana, DELETE), id);
});

test('a client event is recorded again only when its first copy is gone', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  keep(room.store(), WEEK);
  const sent = async (id: string) =>
    ok(await send(room, ana, 's_ana', report(id))).recorded[0]?.eventId ?? assert.fail();
  const old = await sent('ce_old');
  moveTo(room, 19 * DAY);
  const recent = await sent('ce_new');
  moveTo(room, 20 * DAY);
  pruneAll(room.store());
  assert.equal(await sent('ce_new'), recent);
  const again = await sent('ce_old');
  assert.notEqual(again, old);
  assert.equal(logOf(room.store()).at(-1)?.event_id, again);
});

// The private key.

/** Everything in the table of secrets but the salt, as it is stored and in its longer parts. */
function privateKeys(room: Team): string[] {
  const known = room.store().read((tx) => tx.checkpointKey());
  const parts = room
    .raw()
    .prepare("select value from keys where name <> 'hash_salt'")
    .all()
    .flatMap(({ value }) => [String(value), ...String(value).split(/[^\w+/=-]+/)])
    .filter((part) => part.length >= 40 && part !== known);
  assert.ok(parts.length > 0, 'the store has a private key');
  return parts;
}

test('the private key is in no answer, event, checkpoint, log line or error', async (t) => {
  const room = await afterPrune(t);
  const { owner } = room;
  const secrets = privateKeys(room);
  const reads = (Object.keys(ENDPOINTS) as Endpoint[]).filter((each) => each.startsWith('GET '));
  assert.ok(reads.length > 5);
  // Some of these have no handler yet. Their answers count too.
  for (const endpoint of reads) {
    await call(room, endpoint, { token: owner.token, headers: as() });
  }
  refused(await act(room, owner, 'GET /v1/events', { query: '?after=e_none' }), noItem);

  // A prune that fails right when it stores the next checkpoint.
  room.raw().exec(`create trigger broken before insert on checkpoints
    begin select raise(abort, 'no'); end`);
  moveTo(room, 40 * DAY);
  const error = storeError(() => pruneAll(room.store()));
  room.raw().exec('drop trigger broken');
  pruneAll(room.store());

  await until(() => room.log.length === room.answers.length, 'one entry for each answer');
  const told = [
    ...room.answers.map(({ text }) => text),
    ...[logOf(room.store()), checkpointsOf(room.store()), room.log].map((all) =>
      JSON.stringify(all),
    ),
    ...[error.message, error.stack ?? '', JSON.stringify(error)],
  ].join('\n');
  for (const secret of secrets) assert.equal(told.includes(secret), false);
  assert.deepEqual(privateKeys(room), secrets, 'there is still one key');
  isSound(room.store());
});

test('each room has a key of its own', async (t) => {
  const [one, two] = [await afterPrune(t), await afterPrune(t)];
  const keyOf = ({ file }: Team) => {
    const db = connect(file);
    const rows = db.prepare("select value from keys where name <> 'hash_salt'").all();
    db.close();
    return JSON.stringify(rows);
  };
  assert.notEqual(keyOf(one), keyOf(two));
  const publicKey = (room: Team) => room.store().read((tx) => tx.checkpointKey());
  assert.notEqual(publicKey(one), publicKey(two));
});
