/** KC-119. Handoffs and nudges over HTTP: who gets them, what moves with them, and what the log says (D-115). */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Channel, Failure, Id, Lease } from '@koalacode/core';

import {
  accept,
  added,
  addLease,
  allRefused,
  as,
  claim,
  deeds,
  did,
  EDITORS,
  forgotten,
  handOff,
  kinds,
  leasesOf,
  markRead,
  moveTo,
  NOTES,
  newTeam,
  nudge,
  page,
  type Team,
} from './decide-helpers.ts';
import { at, dump } from './helpers.ts';
import { atOnce, HOUR, invalid, joined, noItem, ok, type Person, refused } from './http-helpers.ts';

const MINUTE = 60;
const over: Failure = { code: 'alreadyDecided', params: { what: 'handoff' } };
const facts = ({ id: leaseId, globs, fence, expiresAt }: Lease) => ({
  ...{ leaseId, globs },
  ...{ fence, expiresAt },
});
const to = ({ id: memberId }: Person, client: 'claude-code' | 'codex' | null = null) => ({
  to: { memberId, client },
});
const counts = async (room: Team, person: Person, headers = as()) => {
  const { openHandoffs, unreadNudges } = await did(room, person, 'GET /v1/status', { headers });
  return { openHandoffs, unreadNudges };
};
/** Ana's session holds `src/api/**`, `src/**` around it, and `docs/**`. */
function addLeases(room: Team): void {
  addLease(room, room.ana, 's_ana', ['l_1', 1, 'src/api/**']);
  addLease(room, room.ana, 's_ana', ['l_2', 2, 'src/**']);
  addLease(room, room.ana, 's_ana', ['l_3', 3, 'docs/**']);
}

test('a handoff keeps the leases, and those that overlap them, for its recipient', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim } = room;
  addLeases(room);
  const before = await leasesOf(room, ana);
  const task = await did(room, ana, 'POST /v1/tasks', { body: { title: 'x' } });
  const context = { taskId: task.id, branch: 'topic', commit: '3f2a9c1', worktree: 'harbour-t1' };
  moveTo(room, MINUTE);
  const until = at(31 * MINUTE);
  const actor = ['subagent:codex:a_1', `human:${ana.id}`, 'shared'];
  let id = '';
  const log = await added(room, async () => {
    const sent = { ...to(ben, 'codex'), ...context, leaseIds: ['l_1'] };
    const handoff = ok(await handOff(room, ana, ben, sent, as('s_ana', 'a_1')));
    id = handoff.id;
    const leaseIds = handoff.leaseIds.toSorted();
    assert.deepEqual(
      { ...handoff, leaseIds },
      {
        ...{ id, createdBy: actor[0], onBehalfOf: actor[1], createdAt: at(MINUTE) },
        ...{ ...to(ben, 'codex'), channel: 'shared', state: 'open', draftedBy: 'agent' },
        ...{ ...NOTES, ...context, leaseIds: ['l_1', 'l_2'], acceptedAt: null },
      },
    );
    for (const reader of [ben, kim]) {
      assert.deepEqual((await did(room, reader, 'GET /v1/handoffs')).items, [handoff]);
    }
  });
  const kept = { state: 'pending', reservedFor: ben.id, expiresAt: until } as const;
  const after = before.map((lease) => (lease.id === 'l_3' ? lease : { ...lease, ...kept }));
  assert.deepEqual(await leasesOf(room, ana), after);
  assert.deepEqual(kinds(log), ['lease.pending', 'lease.pending', 'handoff.posted']);
  const [posted, ...pendings] = deeds(log).reverse();
  const { leaseIds, ...data } = (posted?.at(-1) ?? {}) as { leaseIds: Id[] };
  assert.deepEqual(posted?.slice(0, 3), actor);
  assert.deepEqual(data, { handoffId: id, toMemberId: ben.id, toClient: 'codex' });
  assert.deepEqual(leaseIds.toSorted(), ['l_1', 'l_2']);
  const moved = after
    .filter((lease) => lease.id !== 'l_3')
    .map((one) => [...actor, 'lease.pending', { ...facts(one), reservedFor: ben.id }]);
  assert.deepEqual(new Set(pendings), new Set(moved));
});

test('a handoff that names something wrong moves nothing', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim } = room;
  addLeases(room);
  addLease(room, ben, 's_ben', ['l_ben', 4, 'lib/**']);
  const gone = await forgotten(room);
  const post = (more: Parameters<typeof handOff>[3], person = { id: ben.id }, by = as('s_ana')) =>
    handOff(room, ana, person, { leaseIds: ['l_1'], ...more }, by);
  const viewer: Extract<Failure, { code: 'roleDenied' }>['params'] = {
    ...{ reason: 'role', role: 'viewer', needs: [...EDITORS] },
  };
  const unread = { confirmedByMember: false as true };
  await allRefused(room, [
    ['an unknown member', () => post({}, { id: 'm_none' }), noItem],
    ['a forgotten member', () => post({}, gone), noItem],
    ['a nudge to an unknown member', () => nudge(room, ana, { id: 'm_none' }), noItem],
    ['a nudge to a forgotten member', () => nudge(room, ana, gone), noItem],
    ['an unknown task', () => post({ taskId: 't_none' }), noItem],
    ['an unknown lease', () => post({ leaseIds: ['l_1', 'l_none'] }), noItem],
    ["someone else's lease", () => post({ leaseIds: ['l_1', 'l_ben'] }), noItem],
    ["another session's lease", () => post({}, ben, as('s_ana2')), noItem],
    ['nobody has read it', () => post(unread), invalid('confirmedByMember', 'not-allowed')],
    ['a viewer', () => handOff(room, kim, ben), { code: 'roleDenied', params: viewer }],
  ]);
  // What is not sent is null, and a person hands off the leases of all their sessions.
  const { taskId, branch, commit, worktree, leaseIds } = ok(await post({}, ana, as()));
  assert.deepEqual([taskId, branch, commit, worktree], [null, null, null, null]);
  assert.deepEqual(leaseIds.toSorted(), ['l_1', 'l_2']);
});

test('any session of the recipient accepts a handoff, once', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  addLeases(room);
  const oli = await joined(room, 'oli', 'operator');
  // For another client than the one that accepts it.
  const sent = { ...to(ben, 'claude-code'), leaseIds: ['l_1'] };
  const handoff = ok(await handOff(room, ana, ben, sent, as('s_ana')));
  const { id } = handoff;
  const others: Parameters<typeof allRefused>[1] = [
    ['the author', () => accept(room, ana, id, as('s_ana')), noItem],
    ['the owner', () => accept(room, owner, id), noItem],
    ['an operator', () => accept(room, oli, id), noItem],
    ['unknown', () => accept(room, ben, 'h_none', as('s_ben')), noItem],
  ];
  await allRefused(room, others);
  moveTo(room, MINUTE);
  const log = await added(room, async () => {
    const answer = ok(await accept(room, ben, id, as('s_ben')));
    const accepted = { ...handoff, state: 'accepted', acceptedAt: at(MINUTE) };
    assert.deepEqual(answer.handoff, accepted);
    assert.deepEqual((await did(room, kim, 'GET /v1/handoffs')).items, [accepted]);
    const leases = answer.leases.toSorted((a, b) => a.fence - b.fence);
    assert.deepEqual(leases.map((lease) => lease.id).sort(), ['l_1', 'l_2']);
    for (const [index, lease] of leases.entries()) {
      const { state, holder, memberId, reservedFor, fence, grantedAt, expiresAt } = lease;
      assert.deepEqual([state, holder, memberId], ['live', 'agent:codex:s_ben', ben.id]);
      assert.deepEqual([reservedFor, fence, grantedAt], [null, 4 + index, at(MINUTE)]);
      assert.equal(expiresAt, at(MINUTE + HOUR));
    }
    const live = (await leasesOf(room, ana)).filter(({ holder }) => holder.endsWith('s_ben'));
    assert.deepEqual(live, leases);
  });
  assert.deepEqual(kinds(log), ['lease.taken-over', 'lease.taken-over', 'handoff.accepted']);
  const by = ['agent:codex:s_ben', `human:${ben.id}`, 'shared'];
  const moved = (await leasesOf(room, ana))
    .filter((lease) => lease.id !== 'l_3')
    .map((one) => [...by, 'lease.taken-over', { ...facts(one), from: 'agent:codex:s_ana' }]);
  assert.deepEqual(new Set(deeds(log.slice(0, 2))), new Set(moved));
  const accepted = { handoffId: id, leaseIds: handoff.leaseIds };
  assert.deepEqual(deeds(log.slice(2)), [[...by, 'handoff.accepted', accepted]]);
  await allRefused(room, [
    ['again', () => accept(room, ben, id, as('s_ben')), over],
    ['as a person', () => accept(room, ben, id), over],
    // Not that it is over.
    ...others,
  ]);
});

test('two sessions accept at once, and one gets the work', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const { id } = ok(await handOff(room, ben, ana));
  const log = await added(room, async () => {
    const sent = { room, path: `/v1/handoffs/${id}/accept`, token: ana.token, body: {} };
    const answers = await atOnce(['s_ana', 's_ana2'].map((one) => ({ ...sent, headers: as(one) })));
    assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
    refused(answers.find(({ status }) => status === 409) ?? assert.fail(), over);
  });
  assert.deepEqual(kinds(log), ['handoff.accepted']);
});

test('leases that ran out or that others block stay behind', async (t) => {
  for (const late of [false, true]) {
    const room = await newTeam(t);
    const { ana, ben, owner } = room;
    addLeases(room);
    const sent = { leaseIds: ['l_1', 'l_3'] };
    const { id, leaseIds } = ok(await handOff(room, ana, ben, sent, as('s_ana')));
    assert.deepEqual(leaseIds.toSorted(), ['l_1', 'l_2', 'l_3']);
    if (late) moveTo(room, 30 * MINUTE);
    else addLease(room, owner, 's_sam', ['l_sam', 4, 'src/api/a.ts']);
    const log = await added(room, async () => {
      const { handoff, leases } = ok(await accept(room, ben, id, as('s_ben')));
      const moved = leases.map((lease) => lease.id);
      assert.deepEqual(moved, late ? [] : ['l_3']);
      assert.deepEqual(handoff.leaseIds, leaseIds);
    });
    assert.deepEqual(log.at(-1)?.data, { handoffId: id, leaseIds });
    const taken = log.filter(({ kind }) => kind === 'lease.taken-over');
    assert.equal(taken.length, late ? 0 : 1);
  }
});

test('open handoffs show in a new session of the right client, and count in the status', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const ids: Id[] = [];
  const sent = [to(ben), to(ben, 'codex'), to(ben, 'claude-code'), to(ana), to(ben, 'codex')];
  for (const [index, more] of sent.entries()) {
    moveTo(room, index);
    const channel = index === 1 ? 'private' : 'shared';
    ids.push(ok(await handOff(room, ana, ben, { ...more, channel })).id);
  }
  const [any = '', codex = '', claude = '', own = '', last = ''] = ids;
  ok(await accept(room, ben, last));
  const all = (await did(room, ben, 'GET /v1/handoffs')).items;
  const starts: [Person, 'claude-code' | 'codex', Id, Id[]][] = [
    [ben, 'codex', 's_x', [codex, any]],
    // A resume.
    [ben, 'codex', 's_x', [codex, any]],
    [ben, 'claude-code', 's_y', [claude, any]],
    [ana, 'codex', 's_z', [own]],
    [owner, 'codex', 's_o', []],
  ];
  for (const [person, client, sessionId, expected] of starts) {
    const body = { sessionId, client, model: 'unknown', worktree: null, branch: null };
    const { handoffs } = await did(room, person, 'POST /v1/sessions', { body });
    assert.deepEqual(
      handoffs,
      all.filter(({ id }) => expected.includes(id)),
      sessionId,
    );
    assert.equal(handoffs.length, expected.length);
  }
  for (const headers of [as(), as('s_ben')]) {
    assert.equal((await counts(room, ben, headers)).openHandoffs, 3);
  }
  assert.equal((await counts(room, ana)).openHandoffs, 1);
  assert.equal((await counts(room, owner)).openHandoffs, 0);
  ok(await accept(room, ben, any));
  assert.equal((await counts(room, ben)).openHandoffs, 2);

  const cases: [Person, string, Id[]][] = [
    [ben, '?to=me', [last, claude, codex, any]],
    [ben, '?state=open', [own, claude, codex]],
    [ben, '?state=accepted', [last, any]],
    [ben, '?state=open&to=me', [claude, codex]],
    [ana, '?to=me', [own]],
    [owner, '?to=me', []],
  ];
  for (const [person, query, expected] of cases) {
    const found = await page(room, person, 'GET /v1/handoffs', query);
    assert.deepEqual(found, { ids: expected, nextCursor: null }, query);
  }
});

test('a nudge is read once, by the one it is for', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  const me = `human:${ana.id}`;
  let id = '';
  const sending = await added(room, async () => {
    const sent = ok(await nudge(room, ana, kim, { text: 'After lunch?' }, as('s_ana')));
    id = sent.id;
    assert.deepEqual(sent, {
      ...{ id, createdBy: 'agent:codex:s_ana', onBehalfOf: me, createdAt: at(0) },
      ...{ toMemberId: kim.id, channel: 'private', text: 'After lunch?', readAt: null },
    });
    for (const person of [ana, kim]) {
      assert.deepEqual((await did(room, person, 'GET /v1/nudges')).items, [sent]);
    }
  });
  const data = { nudgeId: id, toMemberId: kim.id };
  assert.deepEqual(deeds(sending), [['agent:codex:s_ana', me, 'private', 'nudge.sent', data]]);
  assert.deepEqual(await counts(room, kim), { openHandoffs: 0, unreadNudges: 1 });
  for (const person of [ana, owner]) assert.equal((await counts(room, person)).unreadNudges, 0);

  moveTo(room, 1);
  const before = dump(room.raw());
  for (const person of [ana, ben, owner]) {
    assert.deepEqual(await markRead(room, person, [id, 'n_none']), {});
  }
  assert.deepEqual(await markRead(room, kim, []), {});
  assert.deepEqual(dump(room.raw()), before, 'not theirs to read');

  const second = ok(await nudge(room, ben, kim));
  const unread = async (person: Person) =>
    (await page(room, person, 'GET /v1/nudges', '?unread=true')).ids;
  assert.deepEqual(await unread(kim), [second.id, id]);
  assert.deepEqual(await unread(ana), [], 'only those to me');
  const reading = await added(room, async () => {
    assert.deepEqual(await markRead(room, kim, [id, 'n_none', id]), {});
    moveTo(room, 2);
    assert.deepEqual(await markRead(room, kim, [id]), {});
  });
  const by = `human:${kim.id}`;
  assert.deepEqual(deeds(reading), [[by, by, 'private', 'nudge.read', { nudgeId: id }]]);
  assert.equal((await did(room, ana, 'GET /v1/nudges')).items[0]?.readAt, at(1));
  assert.deepEqual(await unread(kim), [second.id]);
  assert.equal((await counts(room, kim)).unreadNudges, 1);
});

test('the event of a private item is private, and of a shared nudge from a private session too', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  room.store().write((tx) => {
    const session = { sessionId: 's_hush', client: 'codex', memberId: ben.id, ended: false };
    tx.addSession(session as Parameters<typeof tx.addSession>[0], 'private');
  });
  for (const item of ['shared', 'private'] as Channel[]) {
    for (const hidden of [false, true]) {
      const [from, by] = hidden ? ['s_quiet', 's_hush'] : ['s_ana', 's_ben'];
      const log = await added(room, async () => {
        const handoff = ok(await handOff(room, ana, ben, { channel: item }, as(from)));
        const note = ok(await nudge(room, ana, ben, { channel: item }, as(from)));
        assert.deepEqual([handoff.channel, note.channel], [item, item]);
        ok(await accept(room, ben, handoff.id, as(by)));
        await markRead(room, ben, [note.id], as(by));
      });
      const quiet = hidden ? 'private' : item;
      assert.deepEqual(
        log.map((event) => [event.kind, event.channel]),
        [
          ['handoff.posted', item],
          ['nudge.sent', quiet],
          ['handoff.accepted', item],
          ['nudge.read', quiet],
        ],
        `${item} from ${from}`,
      );
    }
  }
});

test('a viewer gets no handoff, and a nudge can go to oneself', async (t) => {
  const room = await newTeam(t);
  const { ana, kim } = room;
  addLeases(room);
  const sent = { leaseIds: ['l_1'] };
  await allRefused(room, [
    [
      'to a viewer',
      () => handOff(room, ana, kim, sent, as('s_ana')),
      invalid('to.memberId', 'not-allowed'),
    ],
  ]);
  const { id } = ok(await nudge(room, ana, ana, {}, as('s_ana')));
  assert.deepEqual((await page(room, ana, 'GET /v1/nudges')).ids, [id]);
  assert.equal((await counts(room, ana, as('s_ana2'))).unreadNudges, 1);
});

test('a handoff accepted outside a session keeps its leases for the next claim', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  addLease(room, ana, 's_ana', ['l_1', 1, 'src/**']);
  const { id } = ok(await handOff(room, ana, ben, { leaseIds: ['l_1'] }, as('s_ana')));
  const log = await added(room, async () => {
    const { leases } = ok(await accept(room, ben, id));
    assert.deepEqual(leases, await leasesOf(room, ana));
    const [{ state, holder, reservedFor, fence } = assert.fail()] = leases;
    assert.deepEqual(
      [state, holder, reservedFor, fence],
      ['pending', `human:${ben.id}`, ben.id, 2],
    );
  });
  assert.deepEqual(kinds(log), ['lease.taken-over', 'handoff.accepted']);
  const { id: claimed, state } = ok(await claim(room, ben, as('s_ben'), ['src/**']));
  assert.deepEqual([claimed, state], ['l_1', 'live']);
});

test('accepting takes globs from the leases of the session, and the log says so', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  addLease(room, ana, 's_ana', ['l_1', 1, 'a.ts']);
  addLease(room, ana, 's_ana', ['l_2', 2, 'b.ts']);
  const { id } = ok(await handOff(room, ana, ben, { leaseIds: ['l_1', 'l_2'] }, as('s_ana')));
  addLease(room, ben, 's_ben', ['l_3', 3, 'a.ts', 'c.ts']);
  addLease(room, ben, 's_ben', ['l_4', 4, 'b.ts']);
  const log = await added(room, async () => {
    const { leases } = ok(await accept(room, ben, id, as('s_ben')));
    assert.deepEqual(leases.map((lease) => lease.id).sort(), ['l_1', 'l_2'], 'only what moved');
  });
  assert.deepEqual(
    log.map(({ kind, data }) => [kind, (data as { leaseId?: Id }).leaseId]),
    [
      ['lease.renewed', 'l_3'],
      ['lease.released', 'l_4'],
      ['lease.taken-over', 'l_1'],
      ['lease.taken-over', 'l_2'],
      ['handoff.accepted', undefined],
    ],
  );
  assert.deepEqual((log[0]?.data as { globs?: string[] } | undefined)?.globs, ['c.ts']);
});

test('unread=false filters nothing', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const ids = [ok(await nudge(room, ana, ben)).id, ok(await nudge(room, ana, ben)).id];
  await markRead(room, ben, ids.slice(0, 1));
  for (const query of ['', '?unread=false']) {
    assert.deepEqual((await page(room, ben, 'GET /v1/nudges', query)).ids, ids.toReversed(), query);
  }
});
