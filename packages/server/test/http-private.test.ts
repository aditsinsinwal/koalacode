/** KC-119. Nobody outside a private handoff or nudge can learn of it, by any endpoint (D-105, D-115). */
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';

import { ENDPOINTS, type Endpoint, type Id } from '@koalacode/core';

import {
  accept,
  act,
  addLease,
  as,
  did,
  handOff,
  type Listed,
  leasesOf,
  markRead,
  moveTo,
  newTeam,
  nudge,
  page,
  type Team,
} from './decide-helpers.ts';
import { dump } from './helpers.ts';
import { type Answer, events, joined, noItem, ok, type Person, refused } from './http-helpers.ts';

const SECRETS = ['wombat', 'bilby', 'quokka', 'numbat'];
const [done, remaining, openQuestions, text] = SECRETS as [string, string, string, string];
const HIDDEN = {
  channel: 'private' as const,
  ...{ done, remaining, openQuestions },
  ...{ branch: `${done}-branch`, worktree: `${done}-tree` },
};

/** The team, the contributor dan, and the operator oli. */
async function withOthers(t: TestContext) {
  const room = await newTeam(t);
  const dan = await joined(room, 'dan');
  const oli = await joined(room, 'oli', 'operator');
  return { room, dan, oli };
}

/** Every endpoint that a viewer reads without an id. The brief has no answer before KC-125. */
const READS = (Object.keys(ENDPOINTS) as Endpoint[]).filter(
  (name) => /^GET [^{]+$/.test(name) && ENDPOINTS[name].roles?.includes('viewer'),
);
const QUERIES: Partial<Record<Endpoint, string[]>> = {
  'GET /v1/handoffs': ['?state=open', '?state=accepted', '?to=me', '?limit=1'],
  'GET /v1/nudges': ['?unread=true', '?limit=1'],
};
/** Everything a member can read, as it was sent. */
async function readAll(room: Team, person: Person): Promise<string[]> {
  const all: string[] = [];
  for (const endpoint of READS) {
    for (const query of ['', ...(QUERIES[endpoint] ?? [])]) {
      const answer = await act(room, person, endpoint, { query });
      if (endpoint !== 'GET /v1/brief') ok(answer);
      all.push(`${endpoint}${query} ${answer.text}`);
    }
  }
  return all;
}
const startAgain = async (room: Team, person: Person): Promise<string> => {
  const sessionId = `s_of-${person.id}`;
  const body = { sessionId, client: 'codex', model: 'unknown', worktree: null, branch: null };
  return (await act(room, person, 'POST /v1/sessions', { body: body as never })).text;
};

/** The ids of the events about handoffs and nudges. */
const privateEvents = (room: Team): Id[] =>
  events(room)
    .filter(({ kind }) => /^(?:handoff|nudge)\./.test(kind))
    .map((event) => event.event_id);

test('for an outsider, a room with a private handoff and nudge is the same as one without', async (t) => {
  const { room, dan } = await withOthers(t);
  const { ana, ben, kim } = room;
  const outsiders = [dan, kim];
  for (const person of outsiders) await startAgain(room, person);
  const sessions = new Map<Person, string>();
  for (const person of outsiders) sessions.set(person, await startAgain(room, person));
  const before = new Map<Person, string[]>();
  for (const person of outsiders) before.set(person, await readAll(room, person));
  const own: Answer[] = [];
  const same = async (when: string) => {
    const from = room.answers.length;
    for (const person of outsiders) {
      assert.deepEqual(await readAll(room, person), before.get(person), when);
    }
    own.push(...room.answers.slice(from));
  };

  // From a shared session, so only the item's own channel hides it.
  const handoff = ok(await handOff(room, ana, ben, HIDDEN, as('s_ana')));
  const note = ok(await nudge(room, ana, ben, { text }, as('s_ana')));
  assert.deepEqual([handoff.channel, note.channel], ['private', 'private']);
  await same('sent');
  for (const reader of [ana, ben]) {
    assert.deepEqual((await did(room, reader, 'GET /v1/handoffs')).items, [handoff]);
    assert.deepEqual((await did(room, reader, 'GET /v1/nudges')).items, [note]);
  }
  ok(await accept(room, ben, handoff.id, as('s_ben')));
  await markRead(room, ben, [note.id], as('s_ben'));
  await same('accepted and read');
  const second = ok(await handOff(room, ana, ben, HIDDEN));
  const from = room.answers.length;
  for (const person of outsiders) {
    assert.equal(await startAgain(room, person), sessions.get(person), 'a new session');
  }
  own.push(...room.answers.slice(from));

  assert.ok(own.length > 60 && READS.length >= 9);
  const all = own.map((answer) => answer.text).join('\n');
  const ids = [handoff.id, second.id, note.id, ...privateEvents(room)];
  assert.equal(ids.length, 8);
  for (const each of [...ids, ...SECRETS]) assert.equal(all.includes(each), false, each);
  const log = JSON.stringify([room.log, events(room)]);
  for (const each of SECRETS) assert.equal(log.includes(each), false, 'no text in the log');
});

test('naming a hidden item is the same as naming one that does not exist', async (t) => {
  const { room, dan, oli } = await withOthers(t);
  const { ana, ben, kim, owner } = room;
  const handoffs = [ok(await handOff(room, ana, ben, HIDDEN)).id];
  handoffs.push(ok(await handOff(room, ana, ben, HIDDEN)).id);
  ok(await accept(room, ben, handoffs[1] ?? ''));
  const nudges = [ok(await nudge(room, ana, ben)).id, ok(await nudge(room, ana, ben)).id];
  await markRead(room, ben, [nudges[1] ?? '']);
  const logged = privateEvents(room);
  assert.equal(logged.length, 6);

  type Ask = (person: Person, id: Id) => Promise<Answer>;
  const cursor =
    (endpoint: Listed): Ask =>
    (person, id) =>
      act(room, person, endpoint, { query: `?cursor=${id}` });
  const after: Ask = (person, id) => act(room, person, 'GET /v1/events', { query: `?after=${id}` });
  const take: Ask = (person, id) => accept(room, person, id);
  const cases: [string, Person[], Id[], Ask][] = [
    ['the cursor of a handoff', [dan, kim], handoffs, cursor('GET /v1/handoffs')],
    ['the cursor of a nudge', [dan, kim, owner, oli], nudges, cursor('GET /v1/nudges')],
    ['an event', [dan, kim], logged, after],
    ['accept', [dan, owner, oli, ana], handoffs, take],
  ];
  const before = dump(room.raw());
  for (const [name, people, ids, ask] of cases) {
    for (const person of people) {
      const unknown = await ask(person, 'x_none');
      refused(unknown, noItem, name);
      for (const id of ids) {
        const answer = await ask(person, id);
        assert.deepEqual([answer.status, answer.text], [unknown.status, unknown.text], name);
      }
    }
  }
  for (const person of [dan, kim, owner, oli, ana]) {
    assert.deepEqual(await markRead(room, person, [...nudges, 'n_none']), {});
  }
  assert.deepEqual(dump(room.raw()), before, 'nothing changes');

  // An event that a request names as its cause is kept only for those who can see it.
  for (const [person, expected] of [
    [dan, null],
    [ben, logged[0]],
  ] as const) {
    const headers = { ...as(), 'Koala-Causation': logged[0] };
    await did(room, person, 'PUT /v1/goal', { headers, body: { text: 'x' } });
    assert.equal(events(room).at(-1)?.causation_id, expected);
  }
});

test('owners and operators see private handoffs, but only their own nudges', async (t) => {
  const { room, dan, oli } = await withOthers(t);
  const { ana, ben, kim, owner } = room;
  const handoff = ok(await handOff(room, ana, ben, HIDDEN));
  const hidden = ok(await nudge(room, ana, ben));
  moveTo(room, 1);
  const open = ok(await nudge(room, ana, ben, { channel: 'shared' }));
  for (const person of [owner, oli]) {
    assert.deepEqual((await did(room, person, 'GET /v1/handoffs')).items, [handoff]);
    const { openHandoffs, unreadNudges } = await did(room, person, 'GET /v1/status');
    assert.deepEqual([openHandoffs, unreadNudges], [0, 0], 'not addressed to them');
  }
  for (const person of [owner, oli, dan, kim]) {
    assert.deepEqual(await page(room, person, 'GET /v1/nudges'), { ids: [], nextCursor: null });
  }
  for (const person of [ana, ben]) {
    const { ids } = await page(room, person, 'GET /v1/nudges');
    assert.deepEqual(ids, [open.id, hidden.id]);
  }
  // The log follows D-105: a shared nudge is no secret, and the owner sees both.
  const sent = async (person: Person) =>
    (await did(room, person, 'GET /v1/events')).items
      .filter(({ kind }) => kind === 'nudge.sent')
      .map(({ data }) => (data as { nudgeId: Id }).nudgeId);
  assert.deepEqual(await sent(owner), [hidden.id, open.id]);
  assert.deepEqual(await sent(dan), [open.id]);
});

test('a page never counts or points at what is hidden', async (t) => {
  const { room, dan } = await withOthers(t);
  const { ana, ben } = room;
  const visible: Record<string, Id[]> = { 'GET /v1/handoffs': [], 'GET /v1/nudges': [] };
  // Hidden, shown, hidden, shown, hidden.
  for (let index = 0; index < 5; index += 1) {
    moveTo(room, index);
    const shown = index % 2 === 1;
    const handoff = ok(await handOff(room, ana, ben, shown ? {} : HIDDEN));
    const note = ok(await nudge(room, ana, shown ? dan : ben));
    if (!shown) continue;
    visible['GET /v1/handoffs']?.unshift(handoff.id);
    visible['GET /v1/nudges']?.unshift(note.id);
  }
  for (const list of ['GET /v1/handoffs', 'GET /v1/nudges'] as const) {
    const [newer = '', older = ''] = visible[list] ?? [];
    const pages: [string, Id[], Id | null][] = [
      ['', [newer, older], null],
      ['?limit=2', [newer, older], null],
      ['?limit=1', [newer], newer],
      [`?limit=1&cursor=${newer}`, [older], null],
      [`?cursor=${older}`, [], null],
    ];
    for (const [query, ids, nextCursor] of pages) {
      assert.deepEqual(await page(room, dan, list, query), { ids, nextCursor }, list + query);
    }
  }
});

test('the leases of a private handoff are open, but not what they moved with', async (t) => {
  const { room, dan } = await withOthers(t);
  const { ana, ben } = room;
  addLease(room, ana, 's_ana', ['l_1', 1, 'src/**']);
  const from = room.answers.length;
  const sent = ok(await handOff(room, ana, ben, { ...HIDDEN, leaseIds: ['l_1'] }, as('s_ana')));
  const mine = room.answers.length;
  assert.equal(mine, from + 1);
  const [lease] = await leasesOf(room, dan);
  assert.deepEqual([lease?.state, lease?.reservedFor], ['pending', ben.id]);
  const seen = (await did(room, dan, 'GET /v1/events')).items.map(({ kind }) => kind);
  assert.ok(seen.includes('lease.pending'));
  await readAll(room, dan);
  const all = room.answers
    .slice(mine)
    .map((answer) => answer.text)
    .join('\n');
  for (const each of [sent.id, ...privateEvents(room), ...SECRETS]) {
    assert.equal(all.includes(each), false, each);
  }
});
