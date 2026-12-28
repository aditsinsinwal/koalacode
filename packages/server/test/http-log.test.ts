/** KC-112. KC-137. POST /v1/events and GET /v1/events: what clients report, and who sees which part of the log. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Id, type RoomEvent, verifyChain } from '@koalacode/core';

import {
  addApprovals,
  added,
  addLease,
  allowed,
  approval,
  as,
  claim,
  DELETE,
  decide,
  deletion,
  handOff,
  hash,
  kinds,
  moveTo,
  newTeam,
  nudge,
  report,
  send,
  type Team,
  told,
  unresolved,
} from './decide-helpers.ts';
import { at, dump, type NewEvent } from './helpers.ts';
import {
  call,
  events,
  invalid,
  joined,
  noItem,
  ok,
  type Person,
  refused,
  refusedAs,
} from './http-helpers.ts';

const outcome = (over: object = {}) => ({
  callId: 'call_1',
  toolName: 'Edit',
  paths: ['src/a.ts'],
  durationMs: 35,
  offline: true,
  occurredAt: at(-3600),
  ...over,
});
const submitted = {
  kind: 'prompt.submitted',
  data: { promptHash: hash('a'), characters: 9 },
};

async function changesNothing(room: Team, work: () => Promise<void>) {
  const before = dump(room.raw());
  await work();
  assert.deepEqual(dump(room.raw()), before);
}

// POST /v1/events.

test('each event is recorded with its own attribution', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const known = events(room)[0]?.event_id ?? '';
  moveTo(room, 5);
  const list = [
    report('ce_1', { ...submitted, correlationId: 'c_1', model: 'one', causationId: known }),
    report('ce_2', { kind: 'tool.completed', data: outcome(), subagentId: 'a_2', model: 'two' }),
    report('ce_3', { kind: 'tool.failed', data: outcome({ paths: null }), causationId: 'e_none' }),
    report('ce_4', { correlationId: 'c_2', subagentId: 'a_1' }),
    report('ce_5', { kind: 'subagent.ended', data: { sessionId: 's_ana', subagentId: 'a_2' } }),
  ];
  // The client is that of the session, whatever the header says.
  const headers = { ...as('s_ana'), 'Koala-Client': 'cli', 'Koala-Correlation': 'c_9' };
  const { token } = ana;
  const recorded = await added(room, async () => {
    const answer = ok(
      await call(room, 'POST /v1/events', { token, headers, body: { events: list } }),
    );
    const stored = events(room).slice(-list.length);
    assert.deepEqual(
      answer.recorded,
      list.map(({ clientEventId }, i) => ({ clientEventId, eventId: stored[i]?.event_id })),
    );
  });
  const actors = ['agent:codex:s_ana', 'subagent:codex:a_2', 'agent:codex:s_ana'];
  actors.push('subagent:codex:a_1', 'agent:codex:s_ana');
  assert.deepEqual(
    recorded.map(told),
    list.map(({ kind, data, correlationId, causationId, model }, i) => ({
      actor_id: actors[i],
      on_behalf_of: `human:${ana.id}`,
      causation_id: causationId === known ? known : null,
      correlation_id: correlationId,
      client: 'codex',
      model,
      channel: 'shared',
      ts: at(5),
      kind,
      data,
    })),
  );
});

test('a client event is recorded once in its session', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const ids = async (who: Person, session: Id, ...list: Parameters<typeof send>[3][]) =>
    ok(await send(room, who, session, ...list)).recorded.map(({ eventId }) => eventId);
  const changed = report('ce_1', { model: 'other' });
  const first = await added(room, async () => {
    const [a, b, again] = await ids(ana, 's_ana', report('ce_1'), report('ce_2'), changed);
    assert.equal(again, a);
    assert.notEqual(a, b);
  });
  assert.deepEqual(
    first.map(({ model }) => model),
    ['unknown', 'unknown'],
  );
  const [one, two] = first.map(({ event_id }) => event_id);
  const second = await added(room, async () => {
    const [three, ...known] = await ids(ana, 's_ana', report('ce_3'), changed, report('ce_2'));
    assert.deepEqual(known, [one, two]);
    assert.notEqual(three, one);
  });
  assert.equal(second.length, 1);
  await changesNothing(room, async () =>
    assert.deepEqual(await ids(ana, 's_ana', report('ce_2')), [two]),
  );
  const others = await added(room, async () => {
    assert.ok(![one, two].includes((await ids(ana, 's_ana2', report('ce_1')))[0]));
    assert.ok(![one, two].includes((await ids(ben, 's_ben', report('ce_1')))[0]));
  });
  assert.equal(others.length, 2);
});

test('events need a session of the member, which may have ended', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim } = room;
  const one = report('ce_1');
  await changesNothing(room, async () => {
    refused(await send(room, ana, undefined, one), invalid('Koala-Session', 'missing'));
    refused(await send(room, ben, 's_ana', one), unresolved('unknown-session'));
    refused(await send(room, ana, 's_none', one), unresolved('unknown-session'));
    const { token } = ana;
    const over = await call(room, 'GET /v1/events', { token, headers: as('s_over') });
    refused(over, unresolved('session-ended'), 'only reports may come late');
  });
  const late = await added(room, async () => ok(await send(room, ana, 's_over', one)));
  assert.deepEqual(
    late.map(({ actor_id }) => actor_id),
    ['agent:codex:s_over'],
  );
  assert.equal(ok(await send(room, kim, 's_kim', one)).recorded.length, 1, 'a viewer');
  assert.deepEqual(ok(await send(room, ana, 's_ana')).recorded, []);
});

test('a batch is recorded whole or not at all', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const good = report('ce_1');
  const ended = (sessionId: Id, subagentId: Id) =>
    report('ce_2', { kind: 'subagent.ended', data: { sessionId, subagentId } });
  const refuses = async (bad: ReturnType<typeof report>) =>
    send(room, ana, 's_ana', good, bad, good);
  await changesNothing(room, async () => {
    for (const subagentId of ['a_none', 'b_1']) {
      refused(await refuses(report('ce_2', { subagentId })), unresolved('unknown-subagent'));
    }
    const foreign = [ended('s_ana', 'b_1'), ended('s_ana', 'a_none'), ended('s_ana2', 'a_1')];
    for (const bad of [...foreign, ended('s_ana2', 'b_1')]) {
      const answer = await refuses(bad);
      refusedAs(answer, 'invalidInput', answer.text);
      const { params } = (answer.body as { error: { params: { field: string; problem: string } } })
        .error;
      assert.match(params.field, /^events\[1\]\.data\.(?:sessionId|subagentId)$/);
      assert.equal(params.problem, 'not-allowed');
    }
    refusedAs(await refuses(report('ce_2', { kind: 'room.created' })), 'invalidInput');
    const many = Array.from({ length: 101 }, (_, i) => report(`ce_${i}`));
    refused(await send(room, ana, 's_ana', ...many), invalid('events', 'too-many'));
  });
  const all = await added(room, async () => {
    const many = Array.from({ length: 100 }, (_, i) => report(`ce_${i}`));
    assert.equal(ok(await send(room, ana, 's_ana', ...many)).recorded.length, 100);
  });
  assert.equal(all.length, 100);
});

// GET /v1/events.

const read = async (room: Team, { token }: Person, query = '', session?: Id) =>
  ok(await call(room, 'GET /v1/events', { token, query, headers: as(session) }));

test('the events of a private session are for its member, owners and operators', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  const lou = await joined(room, 'lou', 'operator');
  addLease(room, ana, 's_quiet', ['l_1', 1, 'src/**'], { expiresAt: at(60) });
  addApprovals(
    room,
    approval('p_1', ana, deletion()),
    approval('p_2', ana, deletion(), {
      expiresAt: at(60),
      callHash: hash('e'),
    }),
  );
  moveTo(room, 60);
  const quiet = await added(room, async () => {
    ok(await send(room, ana, 's_quiet', report('ce_1', submitted)));
    allowed(await decide(room, ana, DELETE, as('s_quiet')), 'p_1');
  });
  const all = [
    'lease.expired',
    'approval.expired',
    'prompt.submitted',
    'approval.used',
    'tool.decided',
  ];
  assert.deepEqual(kinds(quiet), all);
  const [shared] = await added(room, () => decide(room, ana, {}, as('s_ana')));
  const query = `?after=${events(room).at(-7)?.event_id}`;
  const open = all.filter((kind) => /^(?:lease|approval)\./.test(kind));
  const viewers: [string, Person, Id | undefined, string[]][] = [
    ['its member', ana, undefined, all],
    ['another session of its member', ana, 's_ana', all],
    ['an owner', owner, undefined, all],
    ['an operator', lou, undefined, all],
    ['a contributor', ben, undefined, open],
    ['a contributor’s session', ben, 's_ben', open],
    ['a viewer', kim, undefined, open],
  ];
  for (const [name, who, session, expected] of viewers) {
    const { items, more } = await read(room, who, query, session);
    assert.deepEqual([kinds(items), more], [[...expected, 'tool.decided'], false], name);
    // Whole, so that the hash of each can be checked.
    const stored = events(room).filter(({ event_id }) =>
      items.some((item) => item.event_id === event_id),
    );
    assert.deepEqual(items, stored, name);
  }
  assert.ok(shared);
});

/** Adds one event for each letter: `v` that everyone sees, `h` that only ana and the owner see. */
function fill(room: Team, letters: string): void {
  room.store().write((tx) => {
    for (const [i, letter] of [...letters].entries()) {
      tx.append({
        event_id: `e_${i}`,
        actor_id: 'agent:codex:s_quiet',
        on_behalf_of: `human:${room.ana.id}`,
        causation_id: null,
        correlation_id: 'unknown',
        client: 'codex',
        model: 'unknown',
        channel: letter === 'h' ? 'private' : 'shared',
        kind: 'turn.ended',
        data: {},
      } as unknown as NewEvent);
    }
  });
}

/** Follows the log to its end. No page is empty when there is more, and none goes over the limit. */
async function follow(room: Team, who: Person, limit: number, from: Id | null = null, order = '') {
  const found: RoomEvent[] = [];
  const sizes: number[] = [];
  for (let after = from; sizes.length < 1000; ) {
    const cursor = after === null ? '' : `&after=${after}`;
    const { items, more } = await read(room, who, `?limit=${limit}${cursor}${order}`);
    found.push(...items);
    sizes.push(items.length);
    if (!more) return { found, sizes };
    assert.equal(items.length, limit, 'a page with more after it is full');
    after = items.at(-1)?.event_id ?? null;
  }
  return assert.fail('it never ends');
}

test('pages leave hidden events out, and `more` is only about visible ones', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const start = events(room).at(-1)?.event_id ?? '';
  fill(room, 'hvvhhvhvhh');
  const visible = ['e_1', 'e_2', 'e_5', 'e_7'];
  const sizes: Record<number, number[]> = { 1: [1, 1, 1, 1], 2: [2, 2], 3: [3, 1], 4: [4], 5: [4] };
  for (const [limit, expected] of Object.entries(sizes)) {
    const pages = await follow(room, ben, Number(limit), start);
    assert.deepEqual(
      pages.found.map(({ event_id }) => event_id),
      visible,
      limit,
    );
    assert.deepEqual(pages.sizes, expected, limit);
  }
  assert.deepEqual(await read(room, ben, '?after=e_7'), { items: [], more: false });
  for (const who of [ana, owner]) {
    const pages = await follow(room, who, 5, start);
    assert.deepEqual([pages.found.length, pages.sizes], [10, [5, 5]]);
  }
  // A hidden event is like one that does not exist.
  for (const id of ['e_0', 'e_9', 'e_none', '__proto__']) {
    for (const order of ['', '&order=oldest', '&order=newest']) {
      const query = `?after=${id}${order}`;
      const answer = await call(room, 'GET /v1/events', { token: ben.token, query });
      refused(answer, noItem, query);
    }
  }
  assert.equal((await read(room, ana, '?after=e_0')).items[0]?.event_id, 'e_1');
});

test('a long run of hidden events is skipped, and a page has up to 100', async (t) => {
  const room = await newTeam(t);
  const { ben, owner } = room;
  const start = events(room).at(-1)?.event_id ?? '';
  fill(room, `${'h'.repeat(350)}v${'h'.repeat(250)}${'v'.repeat(101)}${'h'.repeat(120)}`);
  const first = await read(room, ben, `?after=${start}&limit=1`);
  assert.deepEqual([first.items.map(({ event_id }) => event_id), first.more], [['e_350'], true]);
  const hundred = await read(room, ben, '?after=e_350');
  assert.deepEqual([hundred.items.length, hundred.more], [100, true]);
  assert.equal(hundred.items[0]?.event_id, 'e_601');
  const last = await read(room, ben, '?after=e_700&limit=100');
  assert.deepEqual([last.items.length, last.more], [1, false]);
  for (const limit of ['0', '101', 'x']) {
    const query = `?limit=${limit}`;
    refusedAs(
      await call(room, 'GET /v1/events', { token: ben.token, query }),
      'invalidInput',
      limit,
    );
  }
  const { found } = await follow(room, owner, 100);
  assert.deepEqual(found, events(room));
  const chain = verifyChain(found, null);
  assert.deepEqual(chain, {
    ok: true,
    value: { events: found.length, lastHash: found.at(-1)?.hash },
  });
});

/** What the request needs (D-125, 2). */
const ORDERED = { 'Koala-Version': '1.4' };
const idsOf = (list: RoomEvent[]): Id[] => list.map(({ event_id }) => event_id);

test('the log can be read from either end, and `after` goes on in the same direction', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  fill(room, 'hvvhhvhvhh');
  const seen = await read(room, ben, '');
  assert.deepEqual(await read(room, ben, '?order=oldest'), seen);
  const newest = { items: seen.items.toReversed(), more: false };
  assert.deepEqual(await read(room, ben, '?order=newest'), newest);
  const cases: [string, Id[], boolean][] = [
    ['?order=newest&limit=1', ['e_7'], true],
    ['?order=newest&limit=2&after=e_7', ['e_5', 'e_2'], true],
    [`?order=newest&after=${seen.items[0]?.event_id}`, [], false],
    ['?order=oldest&limit=2&after=e_1', ['e_2', 'e_5'], true],
    ['?order=oldest&limit=1&after=e_5', ['e_7'], false],
    ['?order=oldest&after=e_7', [], false],
  ];
  for (const [query, ids, more] of cases) {
    const page = await read(room, ben, query);
    assert.deepEqual([idsOf(page.items), page.more], [ids, more], query);
  }
  for (const who of [ana, owner]) {
    const { items } = await read(room, who, '?order=newest');
    assert.deepEqual(items, events(room).toReversed());
  }
  const headers = { ...as(), ...ORDERED };
  const query = '?order=newest';
  ok(await call(room, 'GET /v1/events', { token: ben.token, query, headers }));
});

test('in both directions, pages have every visible event once, also around a full batch', async (t) => {
  const room = await newTeam(t);
  const { ben, owner } = room;
  const hidden = 'h'.repeat(150);
  const letters = `v${hidden}${'v'.repeat(120)}${hidden}v${'h'.repeat(100)}`;
  // The whole log is a multiple of what the server reads at once.
  fill(room, letters.padEnd(600 - events(room).length, 'v'));
  const whole = events(room);
  assert.equal(whole.length, 600);
  const own = whole.filter(({ channel }) => channel === 'shared');
  for (const [who, expected] of [
    [owner, whole],
    [ben, own],
  ] as const) {
    for (const limit of [7, 99, 100]) {
      for (const order of ['oldest', 'newest']) {
        const { found } = await follow(room, who, limit, null, `&order=${order}`);
        const sorted = order === 'oldest' ? expected : expected.toReversed();
        assert.deepEqual(idsOf(found), idsOf(sorted), `${order}, ${limit}`);
      }
    }
  }
});

test('an event that is recorded meanwhile does not move the older pages', async (t) => {
  const room = await newTeam(t);
  const { ben } = room;
  fill(room, 'vvvv');
  assert.deepEqual(idsOf((await read(room, ben, '?order=newest&limit=2')).items), ['e_3', 'e_2']);
  ok(await send(room, ben, 's_ben', report('ce_1')));
  const older = await read(room, ben, '?order=newest&limit=2&after=e_2');
  assert.deepEqual(idsOf(older.items), ['e_1', 'e_0']);
});

test('another order, or two of them, is refused', async (t) => {
  const room = await newTeam(t);
  for (const query of ['?order=up', '?order=Newest', '?order=', '?order=newest&order=newest']) {
    const answer = await call(room, 'GET /v1/events', { token: room.ben.token, query });
    refused(answer, invalid('order', 'not-allowed'), query);
  }
});

// The decisions of D-112 that came after the first tests.

test('a cause is kept only when everyone who can see the event can see it too', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const [hidden] = await added(room, () => send(room, ana, 's_quiet', report('ce_1')));
  const cause = hidden?.event_id ?? assert.fail();
  const headers = { 'Koala-Causation': cause };
  const causes = async (work: () => unknown) =>
    (await added(room, work)).map(({ causation_id }) => causation_id);
  const quiet = { ...as('s_quiet'), ...headers };
  // Everyone sees these events, but not the cause.
  assert.deepEqual(await causes(() => decide(room, ben, {}, headers)), [null]);
  assert.deepEqual(await causes(() => decide(room, ana, {}, headers)), [null]);
  assert.deepEqual(await causes(() => decide(room, owner, {}, headers)), [null]);
  assert.deepEqual(await causes(() => claim(room, ana, quiet, ['a/**'])), [null]);
  const about = report('ce_2', { causationId: cause });
  assert.deepEqual(await causes(() => send(room, ben, 's_ben', about)), [null]);
  assert.deepEqual(await causes(() => send(room, ana, 's_ana', about)), [null]);
  // An addressee sees these, but not the cause.
  assert.deepEqual(await causes(() => handOff(room, ana, ben, { channel: 'private' }, quiet)), [
    null,
  ]);
  assert.deepEqual(await causes(() => nudge(room, ana, ben, {}, quiet)), [null]);
  // Nobody but its member sees this event, and that member can't see the cause.
  room.store().write((tx) => {
    const session = { sessionId: 's_hush', client: 'codex', memberId: ben.id, ended: false };
    tx.addSession(session as Parameters<typeof tx.addSession>[0], 'private');
  });
  assert.deepEqual(await causes(() => send(room, ben, 's_hush', about)), [null]);
  // Whoever sees these sees the cause.
  assert.deepEqual(await causes(() => decide(room, ana, {}, quiet)), [cause]);
  assert.deepEqual(await causes(() => send(room, ana, 's_quiet', about)), [cause]);
  // A cause that everyone sees is always kept, also a lease event that an older version stored as private.
  const [open] = await added(room, () => claim(room, ana, as('s_quiet'), ['b/**']));
  room.store().write((tx) => {
    const { hash: _, prev_hash: __, ts: ___, ...old } = open ?? assert.fail();
    tx.append({ ...old, event_id: 'e_old', channel: 'private' });
  });
  for (const id of [open?.event_id, 'e_old']) {
    const from = { ...as('s_ben'), 'Koala-Causation': id };
    assert.deepEqual(await causes(() => decide(room, ben, {}, from)), [id]);
  }
});

test('the sub-agent of the request is checked, but each event has its own', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const from = (subagent: Id, ...list: ReturnType<typeof report>[]) => {
    const headers = as('s_ana', subagent);
    return call(room, 'POST /v1/events', { token: ana.token, headers, body: { events: list } });
  };
  const [recorded] = await added(room, async () => ok(await from('a_1', report('ce_1'))));
  assert.equal(recorded?.actor_id, 'agent:codex:s_ana');
  await changesNothing(room, async () => {
    refused(await from('a_none', report('ce_2')), unresolved('unknown-subagent'));
    const again = report('ce_1', { subagentId: 'a_none' });
    refused(await send(room, ana, 's_ana', again), unresolved('unknown-subagent'));
  });
});
