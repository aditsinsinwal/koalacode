/** KC-114. KC-147. Sessions and sub-agents over HTTP: starting, resuming and ending them (D-114). */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { StatementSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';

import {
  type Failure,
  type Id,
  type Lease,
  type RequestOf,
  type RoomEvent,
  verifyChain,
} from '@koalacode/core';

import {
  added,
  addLease,
  allowed,
  as,
  claim,
  decide,
  deeds,
  kinds,
  leasesOf,
  newTeam,
  report,
  send,
  type Team,
  told,
  unresolved,
} from './decide-helpers.ts';
import { at, dump, row } from './helpers.ts';
import {
  type Answer,
  call,
  events,
  HOUR,
  invalid,
  invite,
  join_,
  ok,
  type Person,
  probe,
  type Room,
  refused,
  refusedAs,
  revoke,
} from './http-helpers.ts';

type Start = RequestOf<'POST /v1/sessions'>;
type Headers = Record<string, string | undefined>;

const MODEL = 'model-x';
const newSession = (sessionId: Id, over: Partial<Start> = {}): Start => ({
  ...{ sessionId, client: 'codex', model: MODEL },
  ...{ worktree: 'harbour-t1', branch: null, ...over },
});
const start = (
  room: Room,
  { token }: Person,
  id: Id,
  over: Partial<Start> = {},
  headers: Headers = as(),
) => {
  const sent = { 'Koala-Model': MODEL, ...headers };
  return call(room, 'POST /v1/sessions', { token, headers: sent, body: newSession(id, over) });
};
const end = (
  room: Room,
  { token }: Person,
  id: Id,
  leases: 'release' | 'pending' = 'release',
  headers: Headers = as(id),
) => call(room, 'POST /v1/sessions/{id}/end', { token, id, headers, body: { leases } });
const spawn = (
  room: Room,
  { token }: Person,
  id: Id,
  subagentId: Id,
  parentSubagentId: Id | null = null,
  headers: Headers = as(id),
) => {
  const body = { subagentId, parentSubagentId };
  return call(room, 'POST /v1/sessions/{id}/subagents', { token, id, headers, body });
};

const by = (session: Id, { id }: Person, channel = 'shared') => [
  `agent:codex:${session}`,
  `human:${id}`,
  channel,
];
const facts = ({ id: leaseId, globs, fence, expiresAt }: Lease) => ({
  ...{ leaseId, globs },
  ...{ fence, expiresAt },
});
const saltOf = (room: Room) => String(row(room.raw(), 'keys', "name = 'member_salt'")['value']);
const keyOf = (room: Room, { id }: Person) =>
  createHmac('sha256', saltOf(room)).update(id).digest('base64url');
const works = async (room: Room, { token }: Person, headers: Headers) =>
  assert.equal((await probe(room, token, headers)).status, 200, 'it can act');

/** Each is refused like this, and nothing changes. */
async function allRefused(room: Room, cases: [string, () => Promise<Answer>, Failure][]) {
  for (const [name, request, failure] of cases) {
    const before = dump(room.raw());
    refused(await request(), failure, name);
    assert.deepEqual(dump(room.raw()), before, name);
  }
}

test('every role starts a session, which can act at once', async (t) => {
  const room = await newTeam(t);
  const people = [
    ['sam', 'owner', room.owner],
    ['ana', 'contributor', room.ana],
    ['kim', 'viewer', room.kim],
  ] as const;
  for (const [name, role, person] of people) {
    const id = `s_new-${name}`;
    const log = await added(room, async () => {
      const headers = { ...as(), 'Koala-Client': 'claude-code', 'Koala-Correlation': 'c_1' };
      assert.deepEqual(ok(await start(room, person, id, { client: 'claude-code' }, headers)), {
        principal: `agent:claude-code:${id}`,
        resumed: false,
        me: { id: person.id, name, role },
        failMode: 'open-reads',
        hashSalt: keyOf(room, person),
        handoffs: [],
      });
    });
    assert.deepEqual(log.map(told), [
      {
        ts: at(0),
        actor_id: `agent:claude-code:${id}`,
        on_behalf_of: `human:${person.id}`,
        ...{ causation_id: null, correlation_id: 'c_1' },
        ...{ client: 'claude-code', model: MODEL, channel: 'shared' },
        kind: 'session.started',
        data: { sessionId: id, client: 'claude-code', resumed: false },
      },
    ]);
    await works(room, person, as(id));
  }
});

test('each member has their own key for hashes, the same in every session, and nobody gets the salt', async (t) => {
  const room = await newTeam(t);
  const keyFrom = async (person: Person, id: Id) =>
    ok(await start(room, person, id, { client: 'claude-code' }, { 'Koala-Client': 'claude-code' }))
      .hashSalt;
  const first = await keyFrom(room.ana, 's_key-1');
  await room.restart();
  assert.equal(await keyFrom(room.ana, 's_key-2'), first);
  assert.equal(await keyFrom(room.ana, 's_key-1'), first, 'when it resumes');
  const keys = [first, await keyFrom(room.owner, 's_key-3'), await keyFrom(room.kim, 's_key-4')];
  assert.equal(new Set(keys).size, 3);
  assert.equal(
    room.answers.some(({ text }) => text.includes(saltOf(room))),
    false,
  );
});

test('a room from before D-126 gets a new salt, and none of its keys come from the old one', async (t) => {
  const room = await newTeam(t);
  const old = 'a-salt-that-every-member-has';
  room.raw().prepare("delete from keys where name = 'member_salt'").run();
  room.raw().prepare("insert into keys (name, value) values ('hash_salt', ?)").run(old);
  const { hashSalt } = ok(await start(room, room.ana, 's_old', { client: 'codex' }));
  assert.equal(hashSalt, keyOf(room, room.ana));
  assert.notEqual(saltOf(room), old);
  assert.equal(ok(await start(room, room.ana, 's_old', { client: 'codex' })).hashSalt, hashSalt);
});

test('a start does not look at the session headers, but at every other one', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const ignored = [
    as('s_none'),
    as('s_over'),
    as('s_ben'),
    as('s_ana', 'a_none'),
    as(undefined, 'a_1'),
    as('', ''),
    as('not an id'),
    as('x'.repeat(65), 'a.b'),
  ];
  for (const [index, headers] of ignored.entries()) {
    const id = `s_new-${index}`;
    const { principal } = ok(await start(room, ana, id, {}, headers));
    assert.equal(principal, `agent:codex:${id}`, JSON.stringify(headers));
    assert.deepEqual(deeds(events(room).slice(-1))[0]?.slice(0, 3), by(id, ana));
  }
  const other = (headers: Headers) => () => start(room, ana, 's_x', {}, { ...as(), ...headers });
  await allRefused(room, [
    ['client', other({ 'Koala-Client': undefined }), invalid('Koala-Client', 'missing')],
    ['cause', other({ 'Koala-Causation': 'a b' }), invalid('Koala-Causation', 'bad-format')],
  ]);
  refusedAs(await start(room, ana, 's_x', {}, { 'Koala-Version': '0.9' }), 'versionMismatch');
  // Only here. Everywhere else they count.
  const malformed = await end(room, ana, 's_ana', 'release', as('not an id'));
  refused(malformed, invalid('Koala-Session', 'bad-format'));
  refused(await end(room, ana, 's_ana', 'release', as('s_none')), unresolved('unknown-session'));
});

test('a start that is refused changes nothing', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const body = (over: object) => () => start(room, ana, 's_x', over);
  const notAllowed = invalid('client', 'not-allowed');
  const unknown = unresolved('unknown-session');
  await allRefused(room, [
    ["another member's", () => start(room, ben, 's_ana'), unknown],
    ["another member's, ended", () => start(room, ben, 's_over'), unknown],
    // The client would tell that the session exists.
    [
      "another member's client",
      () => start(room, ben, 's_ana', { client: 'claude-code' }),
      unknown,
    ],
    ['the owner', () => start(room, room.owner, 's_quiet'), unknown],
    ['another client', () => start(room, ana, 's_ana', { client: 'claude-code' }), notAllowed],
    ['and ended', () => start(room, ana, 's_over', { client: 'claude-code' }), notAllowed],
    ['no id', body({ sessionId: undefined }), invalid('sessionId', 'missing')],
    ['a bad id', body({ sessionId: 'a b' }), invalid('sessionId', 'bad-format')],
    ['a client without sessions', body({ client: 'cli' }), invalid('client', 'not-allowed')],
    ['a bad channel', body({ channel: 'secret' }), invalid('channel', 'not-allowed')],
    ['a field too many', body({ ended: false }), invalid('ended', 'unknown-field')],
  ]);
});

/** The channel of the next event of a session. */
async function channelNow(room: Room, person: Person, session: Id, clientEventId: Id) {
  const [event] = await added(room, async () =>
    ok(await send(room, person, session, report(clientEventId))),
  );
  return event?.channel;
}

test('a resume keeps the channel, or changes that of later events', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  assert.equal(await channelNow(room, ana, 's_ana', 'e_1'), 'shared');
  const before = events(room);
  const steps = [
    ['s_ana', undefined, 'shared'],
    ['s_ana', 'private', 'private'],
    ['s_ana', undefined, 'private'],
    ['s_ana', 'shared', 'shared'],
    ['s_quiet', undefined, 'private'],
  ] as const;
  for (const [index, [id, channel, expected]] of steps.entries()) {
    const log = await added(room, async () => {
      const { resumed } = ok(await start(room, ana, id, channel === undefined ? {} : { channel }));
      assert.equal(resumed, true);
    });
    const data = { sessionId: id, client: 'codex', resumed: true };
    assert.deepEqual(
      log.map((event) => [event.kind, event.data]),
      [['session.started', data]],
    );
    // For a step that changes the channel, D-114 does not say which one this event has.
    if (channel === undefined) assert.equal(log[0]?.channel, expected);
    assert.equal(await channelNow(room, ana, id, `e_${index + 2}`), expected, `step ${index}`);
  }
  assert.deepEqual(events(room).slice(0, before.length), before);
});

test('an ended session acts again after a resume, without its leases', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const old = ok(await claim(room, ana, as('s_ana'), ['src/**']));
  const [kept = assert.fail()] = ok(await end(room, ana, 's_ana', 'pending')).leases;
  refused(await probe(room, ana.token, as('s_ana')), unresolved('session-ended'));
  assert.equal(ok(await start(room, ana, 's_ana')).resumed, true);
  await works(room, ana, as('s_ana', 'a_2'));
  assert.deepEqual(await leasesOf(room, ana), [kept]);
  const write = (fence: number) =>
    decide(
      room,
      ana,
      { callId: `c_${fence}`, action: 'write', leases: [{ leaseId: old.id, fence }] },
      as('s_ana'),
    );
  assert.equal(ok(await write(old.fence)).decision, 'deny', 'before it is claimed again');
  const again = ok(await claim(room, ana, as('s_ana'), ['src/**']));
  assert.deepEqual([again.id, again.state, again.fence], [old.id, 'live', old.fence + 1]);
  allowed(await write(again.fence), null, [{ id: again.id, expiresAt: again.expiresAt }]);
});

/** Leases of ana, with the ids in another order than the fences. */
async function withLeases(t: TestContext): Promise<Team> {
  const room = await newTeam(t);
  const { ana, ben } = room;
  addLease(room, ana, 's_ana', ['l_z', 1, 'z/**', 'z.md']);
  addLease(room, ana, 's_ana', ['l_over', 2, 'o/**'], { expiresAt: at(60) });
  addLease(room, ana, 's_ana', ['l_kept', 3, 'k/**'], { state: 'pending', reservedFor: ana.id });
  addLease(room, ana, 's_ana2', ['l_2', 4, 'b/**']);
  addLease(room, ben, 's_ben', ['l_ben', 5, 'c/**']);
  addLease(room, ana, 's_ana', ['l_a', 6, 'a/**']);
  room.clock.now = new Date(at(60));
  return room;
}

for (const mode of ['release', 'pending'] as const) {
  test(`ending a session with ${mode} ends it and its own live leases`, async (t) => {
    const room = await withLeases(t);
    const { ana } = room;
    const own = (await leasesOf(room, ana)).filter(({ id }) => ['l_z', 'l_a'].includes(id));
    const others = (await leasesOf(room, ana)).filter(({ id }) => !['l_z', 'l_a'].includes(id));
    const kept = own.map((lease) => ({
      ...lease,
      ...{ state: 'pending' as const, reservedFor: ana.id, expiresAt: at(60 + HOUR / 2) },
    }));
    const log = await added(room, async () => {
      const { leases } = ok(await end(room, ana, 's_ana', mode));
      assert.deepEqual(
        leases.toSorted((a, b) => a.fence - b.fence),
        mode === 'pending' ? kept : [],
      );
    });
    const about =
      mode === 'release'
        ? own.map((lease) => [...by('s_ana', ana), 'lease.released', facts(lease)])
        : kept.map((lease) => [
            ...by('s_ana', ana),
            'lease.pending',
            { ...facts(lease), reservedFor: ana.id },
          ]);
    const rest = deeds(log).filter(([, , , kind]) => kind !== 'lease.expired');
    assert.equal(log.length, rest.length + 1, 'the lease that ran out');
    assert.deepEqual(rest, [
      ...about,
      [...by('s_ana', ana), 'session.ended', { sessionId: 's_ana' }],
    ]);
    const left = mode === 'pending' ? [...others, ...kept] : others;
    assert.deepEqual(
      await leasesOf(room, ana),
      left.toSorted((a, b) => a.fence - b.fence),
    );

    // It can do nothing but report late events, and end again.
    refused(await claim(room, ana, as('s_ana'), ['new/**']), unresolved('session-ended'));
    refused(await spawn(room, ana, 's_ana', 'a_new'), unresolved('session-ended'));
    ok(await send(room, ana, 's_ana', report('e_late')));
    await works(room, ana, as('s_ana2', 'b_1'));
    const before = dump(room.raw());
    for (const headers of [as('s_ana'), as()]) {
      for (const again of ['release', 'pending'] as const) {
        assert.deepEqual(ok(await end(room, ana, 's_ana', again, headers)), { leases: [] });
      }
    }
    assert.deepEqual(dump(room.raw()), before, 'ending again records nothing');
  });
}

test('the session is the actor of its start and end, and a private one stays private', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const log = await added(room, async () => {
    ok(await start(room, ana, 's_x', { channel: 'private' }));
    // The person sends it, outside the session.
    ok(await end(room, ana, 's_x', 'release', as()));
    ok(await end(room, ana, 's_ana2', 'release', as()));
  });
  const data = { sessionId: 's_x', client: 'codex', resumed: false };
  assert.deepEqual(deeds(log), [
    [...by('s_x', ana, 'private'), 'session.started', data],
    [...by('s_x', ana, 'private'), 'session.ended', { sessionId: 's_x' }],
    [...by('s_ana2', ana), 'session.ended', { sessionId: 's_ana2' }],
  ]);
  for (const [reader, count] of [
    [ben, 1],
    [owner, 3],
    [ana, 3],
  ] as const) {
    const { items } = ok(await call(room, 'GET /v1/events', { token: reader.token }));
    assert.equal(items.filter(({ kind }) => kind.startsWith('session.')).length, count);
  }
});

test('only the session itself, or its person, may name it in the path', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const unknown = unresolved('unknown-session');
  const sends = [
    ['end', (who: Person, id: Id, headers: Headers) => end(room, who, id, 'release', headers)],
    [
      'spawn',
      (who: Person, id: Id, headers: Headers) => spawn(room, who, id, `x_${id}`, null, headers),
    ],
  ] as const;
  for (const [name, request] of sends) {
    await allRefused(room, [
      [`${name}: another member`, () => request(ben, 's_ana', as()), unknown],
      [`${name}: the owner`, () => request(owner, 's_quiet', as()), unknown],
      [`${name}: one of another member, ended`, () => request(ben, 's_over', as()), unknown],
      [`${name}: unknown`, () => request(ana, 's_none', as()), unknown],
      [`${name}: a name of JavaScript`, () => request(ana, '__proto__', as()), unknown],
      [`${name}: a bad id`, () => request(ana, 'a.b', as()), invalid('id', 'bad-format')],
    ]);
    const before = dump(room.raw());
    const { body } = await request(ana, 's_ana', as('s_ana2'));
    // Which field is named is left open.
    assert.ok('error' in body && body.error.code === 'invalidInput', name);
    assert.equal(body.error.params.problem, 'not-allowed', name);
    assert.deepEqual(dump(room.raw()), before, name);
    assert.equal((await request(ana, 's_ana', as())).status, 200, name);
    assert.equal((await request(ana, 's_ana2', as('s_ana2'))).status, 200, name);
    if (name === 'end') for (const id of ['s_ana', 's_ana2']) ok(await start(room, ana, id));
  }
});

test('a sub-agent is registered once, and then acts', async (t) => {
  const room = await newTeam(t);
  const { kim } = room;
  ok(await start(room, kim, 's_x', { client: 'claude-code' }));
  const principal = 'subagent:claude-code:a_x';
  const log = await added(room, async () => {
    assert.deepEqual(ok(await spawn(room, kim, 's_x', 'a_x')), { principal });
    ok(await spawn(room, kim, 's_x', 'a_y', 'a_x'));
  });
  const who = ['agent:claude-code:s_x', `human:${kim.id}`, 'shared', 'subagent.started'];
  assert.deepEqual(deeds(log), [
    [...who, { sessionId: 's_x', subagentId: 'a_x', parentSubagentId: null }],
    [...who, { sessionId: 's_x', subagentId: 'a_y', parentSubagentId: 'a_x' }],
  ]);
  const before = dump(room.raw());
  assert.deepEqual(ok(await spawn(room, kim, 's_x', 'a_x')), { principal });
  assert.deepEqual(ok(await spawn(room, kim, 's_x', 'a_x', null, as())), { principal });
  ok(await spawn(room, kim, 's_x', 'a_y', null));
  assert.deepEqual(dump(room.raw()), before, 'sending it again changes nothing');
  await works(room, kim, as('s_x', 'a_y'));
});

test('a sub-agent needs a live session, a parent of its own session, and 8 levels', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  for (let level = 3; level <= 8; level += 1) {
    ok(await spawn(room, ana, 's_ana', `a_${level}`, `a_${level - 1}`));
  }
  await works(room, ana, as('s_ana', 'a_8'));
  const noParent = unresolved('unknown-subagent');
  await allRefused(room, [
    ['a ninth level', () => spawn(room, ana, 's_ana', 'a_9', 'a_8'), unresolved('too-deep')],
    ['an unknown parent', () => spawn(room, ana, 's_ana', 'a_x', 'a_none'), noParent],
    ['itself', () => spawn(room, ana, 's_ana', 'a_x', 'a_x'), noParent],
    ['of another session', () => spawn(room, ana, 's_ana', 'a_x', 'b_1'), noParent],
    ['ended', () => spawn(room, ana, 's_over', 'a_x', null, as()), unresolved('session-ended')],
  ]);
  // The answer for an id that another session has is left open, but it is no error of the server.
  const before = dump(room.raw());
  for (const [who, session] of [
    [ana, 's_ana2'],
    [room.ben, 's_ben'],
  ] as const) {
    const { body } = await spawn(room, who, session, 'a_1');
    assert.ok(!('error' in body) || body.error.code !== 'roomUnreachable', session);
  }
  assert.deepEqual(dump(room.raw()), before);
});

test('revoking ends every open session of the member, and a resume opens one again', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  ok(await claim(room, ana, as('s_ana'), ['src/**']));
  const log = await added(room, async () => ok(await revoke(room, ana.id)));
  assert.equal(log.at(-1)?.kind, 'member.revoked');
  const ended = deeds(log.filter(({ kind }) => kind === 'session.ended'));
  assert.deepEqual(
    ended.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    [
      [...by('s_ana', ana), 'session.ended', { sessionId: 's_ana' }],
      [...by('s_ana2', ana), 'session.ended', { sessionId: 's_ana2' }],
      [...by('s_quiet', ana, 'private'), 'session.ended', { sessionId: 's_quiet' }],
    ],
  );
  assert.deepEqual(kinds(log).toSorted(), [
    'lease.released',
    'member.revoked',
    ...['session.ended', 'session.ended', 'session.ended'],
  ]);
  await works(room, ben, as('s_ben'));
  await works(room, owner, as('s_sam'));

  const { token } = ok(await join_(room, await invite(room, ana.id)));
  const back = { ...ana, token };
  refused(await probe(room, token, as('s_ana')), unresolved('session-ended'));
  assert.equal(ok(await start(room, back, 's_ana')).resumed, true);
  await works(room, back, as('s_ana'));
  refused(await probe(room, token, as('s_ana2')), unresolved('session-ended'));
});

test('finding who acts does not read every session and sub-agent of the room', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  room.store().write((tx) => {
    for (let index = 0; index < 60; index += 1) {
      const sessionId = `s_many-${index}`;
      tx.addSession({ sessionId, client: 'codex', memberId: ben.id, ended: false });
      tx.addSubagent({ subagentId: `a_many-${index}`, sessionId, parentSubagentId: null });
    }
  });
  let most = 0;
  const { all } = StatementSync.prototype;
  t.after(() => {
    StatementSync.prototype.all = all;
  });
  StatementSync.prototype.all = function (this: StatementSync, ...values) {
    const rows = Reflect.apply(all, this, values) as ReturnType<typeof all>;
    most = Math.max(most, rows.length);
    return rows;
  };
  await works(room, ana, as('s_ana', 'a_2'));
  allowed(await decide(room, ana, {}, as('s_ana', 'a_2')));
  ok(await claim(room, ana, as('s_ana', 'a_2'), ['src/**']));
  assert.ok(most > 0, 'the reads are counted');
  assert.ok(most < 60, `${most} rows at once`);
});

test('a request of the person about a private session is recorded as the session, and only its leases are shared', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  addLease(room, ana, 's_quiet', ['l_1', 1, 'a/**']);
  const person = { ...as(), 'Koala-Client': 'cli' };
  const log = await added(room, async () => {
    ok(await spawn(room, ana, 's_quiet', 'a_x', null, person));
    ok(await end(room, ana, 's_quiet', 'pending', person));
    ok(await start(room, ana, 's_quiet', {}, person));
    ok(await claim(room, ana, as('s_quiet'), ['b/**']));
    ok(await end(room, ana, 's_quiet', 'release', person));
  });
  const recorded = ['subagent.started', 'lease.pending', 'session.ended', 'session.started'];
  recorded.push('lease.granted', 'lease.released', 'session.ended');
  assert.deepEqual(
    log.map(({ actor_id, on_behalf_of, channel, client, kind }) => [
      ...[actor_id, on_behalf_of, channel],
      ...[client, kind],
    ]),
    recorded.map((kind) => [
      ...by('s_quiet', ana, kind.startsWith('lease.') ? 'shared' : 'private'),
      ...['codex', kind],
    ]),
  );
});

test('the start that changes the channel is already on the new one', async (t) => {
  const room = await newTeam(t);
  for (const channel of ['private', 'shared'] as const) {
    const log = await added(room, async () =>
      ok(await start(room, room.ana, 's_ana', { channel })),
    );
    assert.deepEqual(
      log.map((event) => [event.kind, event.channel]),
      [['session.started', channel]],
    );
  }
});

test('a sub-agent id belongs to one session, and is refused once that has ended', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const taken = unresolved('unknown-subagent');
  ok(await end(room, ana, 's_ana'));
  await allRefused(room, [
    ['of their other session', () => spawn(room, ana, 's_ana2', 'a_1'), taken],
    ['with a parent there', () => spawn(room, ana, 's_ana2', 'a_2', 'b_1'), taken],
    ['of another member', () => spawn(room, ben, 's_ben', 'a_1'), taken],
    ['ended', () => spawn(room, ana, 's_ana', 'a_1', null, as()), unresolved('session-ended')],
  ]);
});

test('naming another session in the header is an error of that header', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const failure = invalid('Koala-Session', 'not-allowed');
  const unknown = unresolved('unknown-session');
  await allRefused(room, [
    ['end', () => end(room, ana, 's_ana', 'release', as('s_ana2')), failure],
    ['end, ended', () => end(room, ana, 's_over', 'release', as('s_ana2')), failure],
    ['spawn', () => spawn(room, ana, 's_ana', 'a_x', null, as('s_ana2')), failure],
    // The header must not tell that the session exists.
    ["another member's", () => end(room, ben, 's_ana', 'release', as('s_ben')), unknown],
  ]);
});

test('a revoke records the client of each session that it ends', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  ok(await start(room, ana, 's_claude', { client: 'claude-code' }));
  const log = await added(room, async () => {
    const headers = { ...as(), 'Koala-Client': 'cli', 'Koala-Correlation': 'c_1' };
    const { token } = owner;
    ok(await call(room, 'POST /v1/members/{id}/revoke', { token, id: ana.id, headers, body: {} }));
  });
  assert.deepEqual(
    log.map(({ kind, client, correlation_id }) => [kind, client, correlation_id]),
    [
      ['session.ended', 'codex', 'c_1'],
      ['session.ended', 'codex', 'c_1'],
      ['session.ended', 'claude-code', 'c_1'],
      ['session.ended', 'codex', 'c_1'],
      ['member.revoked', 'cli', 'c_1'],
    ],
  );
});

// Secrets.

test('a model that looks like a secret is stored redacted, and such an id is refused', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const secret = `${'gh'}p_${'aB3dE6gH9'.repeat(4)}`;
  const model = `model-${secret}`;
  ok(await start(room, ana, 's_new', { model }));
  ok(await send(room, ana, 's_new', report('c_1', { model })));

  const bodies = room.raw().prepare('select body from events order by seq').all();
  const stored = bodies.map(({ body }) => JSON.parse(String(body)) as RoomEvent);
  assert.equal(verifyChain(stored, null).ok, true);
  const last = stored.slice(-2).map(({ kind, model }) => [kind, model]);
  assert.deepEqual(last, [
    ['session.started', 'model-[redacted]'],
    ['turn.ended', 'model-[redacted]'],
  ]);

  refused(await start(room, ana, secret), invalid('sessionId', 'bad-format'));
  refused(await spawn(room, ana, 's_new', secret), invalid('subagentId', 'bad-format'));
  refused(await probe(room, ana.token, as(secret)), invalid('Koala-Session', 'bad-format'));
  assert.equal(JSON.stringify([dump(room.raw()), room.answers, room.log]).includes(secret), false);
});
