/** KC-112. KC-127. Issue #140. POST /v1/decide: the order of its checks, counting, approvals and what it records. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { DecideRequest, Failure, Id } from '@koalacode/core';

import {
  addApprovals,
  added,
  addLease,
  allowed,
  approval,
  as,
  capReached,
  counted,
  DELETE,
  decide,
  deletion,
  denied,
  EDITORS,
  edit,
  fate,
  hash,
  kinds,
  MIDNIGHT,
  moveTo,
  newTeam,
  noApproval,
  setCaps,
  type Team,
  told,
  unresolved,
} from './decide-helpers.ts';
import { at, dump, SETTINGS } from './helpers.ts';
import {
  atOnce,
  badToken,
  HOUR,
  invalid,
  ok,
  probe,
  refused,
  refusedAs,
  secret,
} from './http-helpers.ts';

const CI = '.github/ci.yml';
const write = (...paths: string[]): Partial<DecideRequest> => ({ action: 'write', paths });
const execute = (...paths: string[]): Partial<DecideRequest> => ({ action: 'execute', paths });

const viewerDenied: Failure = {
  code: 'roleDenied',
  params: { reason: 'role', role: 'viewer', needs: [...EDITORS] },
};
const leaseRequired = (...paths: string[]): Failure => ({
  code: 'leaseRequired',
  params: { paths },
});
const conflict = (...globs: string[]): Failure => ({
  code: 'leaseConflict',
  params: { globs, holderName: 'sam', holderClient: 'codex', expiresAt: at(HOUR) },
});
const isProtected = (callId: Id, ...paths: string[]): Failure => ({
  code: 'protectedPath',
  params: { paths, approvers: ['owner', 'operator'], callId },
});
const waitsFor = (approvalId: Id, actionClass: 'destructive' | 'protected-path'): Failure => ({
  code: 'approvalPending',
  params: {
    approvalId,
    actionClass,
    approvers: actionClass === 'destructive' ? [...EDITORS] : ['owner', 'operator'],
    expiresAt: at(24 * HOUR),
  },
});

// The order.

test('the first check that fails decides, in the order of the contract', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  setCaps(room, ben, 0);
  setCaps(room, kim, 0);
  addLease(room, owner, 's_sam', ['l_sam', 1, 'src/sam/**']);
  addLease(room, ana, 's_ana', ['l_ana', 2, 'src/ana/**', '.github/**']);
  addApprovals(
    room,
    approval('p_edit', ana, edit('app/yarn.lock'), { state: 'pending' }),
    approval('p_delete', ana, deletion(), { state: 'pending', callHash: hash('e') }),
  );
  const shows = (leaseId: Id, fence: number) => ({ leases: [{ leaseId, fence }] });
  const mine = shows('l_ana', 2);
  const stale = (leaseId: Id, presented: number): Failure => ({
    code: 'staleFence',
    params: { leaseId, presented },
  });
  const both = { destructive: 'delete-files' } as const;
  const known: Record<Id, typeof ana> = { s_sam: owner, s_ben: ben, s_kim: kim };
  const order: [string, Id, Partial<DecideRequest>, Failure, typeof ana?][] = [
    ['actor, then role', 's_none', write('src/a.ts'), unresolved('unknown-session'), kim],
    ['actor, then cap', 's_ana', {}, unresolved('unknown-session'), ben],
    ['actor, then approval', 's_over', DELETE, unresolved('session-ended')],
    ['role, then cap and lease', 's_kim', write('src/sam/a.ts'), viewerDenied],
    ['role, then cap and approval', 's_kim', DELETE, viewerDenied],
    ['cap, for a read', 's_kim', {}, capReached(0)],
    ['cap, then lease', 's_ben', write('src/sam/a.ts'), capReached(0)],
    ['cap, then approvals', 's_ben', { ...DELETE, paths: [CI] }, capReached(0)],
    [
      'stale, then conflict',
      's_ana',
      { ...write('src/sam/a.ts'), ...shows('l_sam', 9) },
      stale('l_sam', 9),
    ],
    ['stale, then protected', 's_ana', { ...write(CI), ...shows('l_ana', 1) }, stale('l_ana', 1)],
    ['conflict, then no lease', 's_ana', write('src/sam/a.ts', 'b.ts'), conflict('src/sam/**')],
    ['no lease, then conflict', 's_ana', write('b.ts', 'src/sam/a.ts'), leaseRequired('b.ts')],
    ['a lease below the folder', 's_ana', write('src'), conflict('src/sam/**')],
    ['a lease not shown', 's_ana', write('src/ana/a.ts'), leaseRequired('src/ana/a.ts')],
    ['a lease for other paths', 's_ana2', { ...write('b.ts'), ...mine }, leaseRequired('b.ts')],
    [
      'lease, then approvals',
      's_ana2',
      { ...write('app/yarn.lock'), ...both },
      leaseRequired('app/yarn.lock'),
    ],
    [
      'protected, then destructive',
      's_ana',
      { ...write('src/ana/a.ts', CI), ...both, ...mine },
      isProtected('c_16', CI),
    ],
    ['protected, in a command', 's_ana', execute('a.ts', CI), isProtected('c_17', CI)],
    [
      'asked for, then destructive',
      's_ana',
      { ...DELETE, paths: ['app/yarn.lock'] },
      waitsFor('p_edit', 'protected-path'),
    ],
    ['destructive', 's_ana', DELETE, noApproval('none', 'c_19')],
    [
      'destructive, asked for',
      's_ana',
      { ...DELETE, callHash: hash('e') },
      waitsFor('p_delete', 'destructive'),
    ],
  ];
  for (const [
    index,
    [name, session, over, failure, who = known[session] ?? ana],
  ] of order.entries()) {
    const callId = `c_${index}`;
    const recorded = await added(room, async () =>
      denied(await decide(room, who, { callId, ...over }, as(session)), failure, name),
    );
    const told = recorded.map(({ kind, data }) => [kind, 'code' in data && data.code]);
    const isKnown = failure.code !== 'principalUnresolved';
    assert.deepEqual(told, isKnown ? [['tool.decided', failure.code]] : [], name);
  }
});

test('what is not asked of a call', async (t) => {
  const room = await newTeam(t);
  const { ana, kim, owner } = room;
  addLease(room, owner, 's_sam', ['l_sam', 1, 'src/**', '.github/**']);
  const leases = [{ leaseId: 'l_sam', fence: 1 }];
  allowed(await decide(room, kim, { paths: [CI] }), null, [], 'a viewer reads a protected path');
  allowed(await decide(room, ana, { paths: [CI] }), null, [], 'and so does a contributor');
  allowed(await decide(room, ana, { paths: ['src/a.ts'], outsideRepo: true }));
  allowed(await decide(room, ana, execute('src/a.ts')), null, [], 'a command needs no lease');
  allowed(await decide(room, ana, { action: 'execute', paths: null }));
  // The suggested policy asks no approval of an owner for a protected path.
  const held = [{ id: 'l_sam', expiresAt: at(HOUR) }];
  allowed(await decide(room, owner, { ...write(CI, 'src/a.ts'), leases }, as('s_sam')), null, held);
  // A person has no live lease, also not that of their own session.
  const conflicts = await decide(room, owner, { ...write('src/a.ts'), callId: 'call_2' });
  denied(conflicts, conflict('src/**'));
});

test('a request that is refused as a whole stays an error and leaves nothing', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  setCaps(room, ana, 0);
  const before = dump(room.raw());
  const nobody = { ...ana, token: secret('kc') };
  refused(await decide(room, nobody, {}, as('s_none')), badToken('unknown'));
  const paths = invalid('paths', 'not-allowed');
  refused(await decide(room, ana, { action: 'write', paths: null }, as('s_ana')), paths);
  const extra = { command: 'x' } as object;
  refused(await decide(room, ana, extra), invalid('command', 'unknown-field'));
  const old = { ...as('s_none'), 'Koala-Version': '0.9' };
  refusedAs(await decide(room, ana, {}, old), 'versionMismatch');
  room.ticks.frozen = true;
  for (let sent = 0; sent < 100; sent += 1) await probe(room, ana.token);
  refusedAs(await decide(room, ana, {}, as('s_none')), 'rateLimited');
  assert.deepEqual(dump(room.raw()), before);
});

test('a write with no paths is refused, unless it is outside the repository', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const before = dump(room.raw());
  refused(await decide(room, ana, write(), as('s_ana')), invalid('paths', 'not-allowed'));
  assert.deepEqual(dump(room.raw()), before);
  allowed(await decide(room, ana, { ...write(), outsideRepo: true }, as('s_ana')));
});

// Counting.

test('a call counts once, by its id and its hash', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  setCaps(room, ana, 2);
  const [a, b, c] = ['a', 'b', 'c'].map((id) => ({ callId: id }));
  allowed(await decide(room, ana, a, as('s_ana')));
  allowed(await decide(room, ana, a, as('s_ana')), null, [], 'again');
  allowed(await decide(room, ana, a, as('s_ana2')), null, [], 'again in another session');
  // A denied call counts too, and so does one of a sub-agent.
  const free = { ...b, ...write('b.ts') };
  denied(await decide(room, ana, free, as('s_ana2', 'b_1')), leaseRequired('b.ts'));
  denied(await decide(room, ana, c, as('s_ana')), capReached(2));
  denied(await decide(room, ana, c), capReached(2), 'as a person');
  denied(await decide(room, ana, { ...a, callHash: hash('b') }), capReached(2), 'another call');
  allowed(await decide(room, ana, a), null, [], 'a counted call at the cap');
  allowed(await decide(room, ben, c), null, [], 'another member');
  const today = '2027-03-04';
  const both = [`ana a a ${today}`, `ana b a ${today}`];
  assert.deepEqual(counted(room), [...both, `ben c a ${today}`]);

  setCaps(room, ana, 3);
  allowed(await decide(room, ana, c), null, [], 'a raised cap works at once');
  denied(await decide(room, ana, { callId: 'd' }), capReached(3));
  setCaps(room, ana, 0);
  allowed(await decide(room, ana, a), null, [], 'a lowered cap takes nothing back');
  denied(await decide(room, ana, { callId: 'd' }), capReached(0));
  assert.deepEqual(counted(room), [...both, `ana c a ${today}`, `ben c a ${today}`]);
});

test('another call with a known id counts again', async (t) => {
  const room = await newTeam(t);
  setCaps(room, room.ana, 2);
  allowed(await decide(room, room.ana));
  allowed(await decide(room, room.ana, { callHash: hash('b') }));
  denied(await decide(room, room.ana, { callHash: hash('c') }), capReached(2));
  assert.equal(counted(room).length, 2);
});

test('a count ends at midnight, and a call keeps its first day', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  setCaps(room, ana, 1);
  moveTo(room, MIDNIGHT - 0.001);
  allowed(await decide(room, ana, { callId: 'a' }));
  denied(await decide(room, ana, { callId: 'b' }), capReached(1));
  moveTo(room, MIDNIGHT);
  allowed(await decide(room, ana, { callId: 'a' }), null, [], 'yesterday’s call');
  allowed(await decide(room, ana, { callId: 'b' }), null, [], 'it did not count today');
  denied(await decide(room, ana, { callId: 'c' }), capReached(1, at(MIDNIGHT + 24 * HOUR)));
  allowed(await decide(room, ana, { callId: 'a' }));
  assert.deepEqual(counted(room), ['ana a a 2027-03-04', 'ana b a 2027-03-05']);
});

test('a call refused for the role counts, and one of nobody does not', async (t) => {
  const room = await newTeam(t);
  const { kim } = room;
  setCaps(room, kim, 2);
  denied(await decide(room, kim, { callId: 'x' }, as('s_none')), unresolved('unknown-session'));
  denied(
    await decide(room, kim, { callId: 'x' }, as('s_kim', 'a_1')),
    unresolved('unknown-subagent'),
  );
  allowed(await decide(room, kim, { callId: 'a' }));
  // Refused before the cap is checked, so the count passes it.
  for (const callId of ['b', 'c']) {
    denied(await decide(room, kim, { callId, ...write('b.ts') }), viewerDenied);
  }
  denied(await decide(room, kim, { callId: 'd' }), capReached(2));
  const ids = counted(room).map((line) => line.split(' ')[1]);
  assert.deepEqual(ids, ['a', 'b', 'c']);
  setCaps(room, kim, 3);
  denied(await decide(room, kim, { callId: 'd' }), capReached(3));
});

// Approvals.

const usedEvents = async (room: Team, work: () => unknown) =>
  (await added(room, work)).flatMap(({ kind, data }) =>
    kind === 'approval.used' || kind === 'tool.decided'
      ? [`${kind} ${'approvalId' in data ? data.approvalId : ''}`]
      : [kind],
  );

test('an approval is used by the first call it allows, and by no other', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  addApprovals(room, approval('p_1', ana, deletion()));
  const [first, second] = [
    { ...DELETE, callId: 'a' },
    { ...DELETE, callId: 'b' },
  ];
  denied(await decide(room, ben, first), noApproval('none', 'a'), 'another person');
  denied(await decide(room, ana, { ...first, callHash: hash('e') }), noApproval('none', 'a'));
  assert.deepEqual(fate(room, 'p_1'), ['approved', null]);

  const once = await usedEvents(room, async () => allowed(await decide(room, ana, first), 'p_1'));
  assert.deepEqual(once, ['approval.used p_1', 'tool.decided p_1']);
  assert.deepEqual(fate(room, 'p_1'), ['used', 'a']);
  const again = await usedEvents(room, async () => allowed(await decide(room, ana, first), 'p_1'));
  assert.deepEqual(again, ['tool.decided p_1']);
  denied(await decide(room, ana, second), noApproval('used', 'b'));
  assert.deepEqual(fate(room, 'p_1'), ['used', 'a']);

  addApprovals(room, approval('p_2', ana, deletion()));
  allowed(await decide(room, ana, second, as('s_ana')), 'p_2');
  allowed(await decide(room, ana, first), 'p_1');
});

test('a protected path needs an approval that has every one of them', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  addLease(room, ana, 's_ana', ['l_1', 1, '**']);
  addApprovals(room, approval('p_1', ana, edit(CI, 'yarn.lock')));
  const leases = [{ leaseId: 'l_1', fence: 1 }];
  const ask = (callId: Id, ...paths: string[]) =>
    decide(room, ana, { callId, ...write(...paths), leases }, as('s_ana'));
  const held = [{ id: 'l_1', expiresAt: at(HOUR) }];
  const three = [CI, 'yarn.lock', 'app/yarn.lock'];
  denied(await ask('a', 'a.ts', ...three), isProtected('a', ...three));
  allowed(await ask('b', 'a.ts'), null, held);
  assert.deepEqual(fate(room, 'p_1'), ['approved', null]);
  allowed(await ask('c', 'a.ts', CI), 'p_1', held);
  denied(await ask('d', 'yarn.lock'), isProtected('d', 'yarn.lock'));
});

test('a call of both kinds uses both approvals, or none', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const both = { ...DELETE, callId: 'a', paths: ['b.ts', CI] };
  const isUnused = (id: Id) => assert.deepEqual(fate(room, id), ['approved', null]);
  addApprovals(room, approval('p_edit', ana, edit(CI)));
  const none = await usedEvents(room, async () =>
    denied(await decide(room, ana, both), noApproval('none', 'a')),
  );
  assert.deepEqual(none.length, 1);
  isUnused('p_edit');
  addApprovals(room, approval('p_delete', ana, deletion()));
  const noLease = { ...both, action: 'write' } as const;
  denied(await decide(room, ana, noLease), leaseRequired('b.ts', CI));
  isUnused('p_edit');
  isUnused('p_delete');

  const used = await usedEvents(room, async () =>
    allowed(await decide(room, ana, both), 'p_delete'),
  );
  assert.deepEqual(used.slice(0, 2).sort(), ['approval.used p_delete', 'approval.used p_edit']);
  assert.deepEqual(used.slice(2), ['tool.decided p_delete']);
  assert.deepEqual([fate(room, 'p_edit'), fate(room, 'p_delete')], Array(2).fill(['used', 'a']));
  const again = await usedEvents(room, async () =>
    allowed(await decide(room, ana, both), 'p_delete'),
  );
  assert.deepEqual(again, ['tool.decided p_delete']);
});

test('the room’s own policy says who needs an approval', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  addApprovals(room, approval('p_1', ana, deletion()));
  const nobody = { requiredFor: [], approvers: ['owner' as const] };
  const approvalPolicy = { ...SETTINGS.approvalPolicy, destructive: nobody };
  const protectedPaths = ['docs/**'];
  room.store().write((tx) => tx.saveSettings({ ...SETTINGS, approvalPolicy, protectedPaths }));
  allowed(await decide(room, ana, DELETE));
  assert.deepEqual(fate(room, 'p_1'), ['approved', null]);
  allowed(await decide(room, ana, { callId: 'b', ...execute(CI) }));
  denied(
    await decide(room, ana, { callId: 'c', ...execute('DOCS/a.md') }),
    isProtected('c', 'DOCS/a.md'),
  );
});

test('requests at the same moment share one approval and one count', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const body = { toolName: 'Tool', outsideRepo: false, leases: [], ...DELETE };
  const ask = ({ token }: typeof ana, ...bodies: object[]) =>
    atOnce(bodies.map((each) => ({ room, path: '/v1/decide', token, body: { ...body, ...each } })));
  const decisions = async (answers: ReturnType<typeof atOnce>) =>
    (await answers).map((answer) => (ok(answer) as { decision: string }).decision).sort();
  addApprovals(room, approval('p_1', ana, deletion()));
  const ids = [{ callId: 'a' }, { callId: 'b' }, { callId: 'c' }];
  const once = await added(room, async () =>
    assert.deepEqual(await decisions(ask(ana, ...ids)), ['allow', 'deny', 'deny']),
  );
  assert.equal(kinds(once).filter((kind) => kind === 'approval.used').length, 1);
  setCaps(room, ben, 1);
  const reads = ids.map((id) => ({ ...id, action: 'read', destructive: null }));
  assert.deepEqual(await decisions(ask(ben, ...reads)), ['allow', 'deny', 'deny']);
  assert.equal(counted(room).filter((line) => line.startsWith('ben')).length, 1);
});

// The record.

test('each answer is recorded with who asked, for what, and why', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  addLease(room, ana, 's_ana', ['l_1', 1, 'src/**']);
  addLease(room, ana, 's_ana', ['l_2', 2, 'docs/**']);
  addApprovals(room, approval('p_1', ana, deletion()));
  const about = { 'Koala-Correlation': 'c_1', 'Koala-Model': 'some-model' };
  const by = (actor: string, kind: string, data: object, over: object = {}) => ({
    actor_id: actor,
    on_behalf_of: `human:${ana.id}`,
    causation_id: null,
    correlation_id: 'c_1',
    client: 'codex',
    model: 'some-model',
    channel: 'shared',
    ts: at(5),
    kind,
    data,
    ...over,
  });
  moveTo(room, 5);
  const leases = [
    { leaseId: 'l_1', fence: 1 },
    { leaseId: 'l_2', fence: 2 },
  ];
  // The sub-agent of a session writes with the session's lease.
  const asked = { ...write('src/a.ts', 'src/b.ts'), outsideRepo: true, leases };
  const data = {
    callId: 'call_1',
    callHash: hash('a'),
    toolName: 'Tool',
    action: 'write',
    paths: ['src/a.ts', 'src/b.ts'],
    outsideRepo: true,
    destructive: null,
    decision: 'allow',
    code: null,
    leaseIds: ['l_1'],
    approvalId: null,
  };
  const own = await added(room, async () => {
    const answer = await decide(room, ana, asked, { ...as('s_ana', 'a_2'), ...about });
    allowed(answer, null, [{ id: 'l_1', expiresAt: at(HOUR) }]);
  });
  assert.deepEqual(own.map(told), [by('subagent:codex:a_2', 'tool.decided', data)]);

  const refusal = { ...data, decision: 'deny', code: 'leaseRequired', leaseIds: [], paths: ['x'] };
  const person = await added(room, async () => {
    const answer = await decide(
      room,
      ana,
      { ...asked, paths: ['x'] },
      { ...about, 'Koala-Client': 'cli' },
    );
    denied(answer, leaseRequired('x'));
  });
  const human = { client: 'cli', model: 'unknown' };
  assert.deepEqual(person.map(told), [by(`human:${ana.id}`, 'tool.decided', refusal, human)]);

  // The session decides about the channel, but not of `approval.used`, which everyone sees.
  const quiet = await added(room, async () =>
    allowed(await decide(room, ana, DELETE, { ...as('s_quiet'), ...about }), 'p_1'),
  );
  const { action, callHash, destructive, paths } = DELETE;
  const deleted = { ...data, action, callHash, destructive, paths, outsideRepo: false };
  const hidden = { channel: 'private' };
  assert.deepEqual(quiet.map(told), [
    by('agent:codex:s_quiet', 'approval.used', { approvalId: 'p_1' }),
    by(
      'agent:codex:s_quiet',
      'tool.decided',
      { ...deleted, leaseIds: [], approvalId: 'p_1' },
      hidden,
    ),
  ]);
});

test('a log of 20,000 events does not slow a decision down', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  // The fastest of 20. A busy computer slows some of them down, but a slow query slows all of them.
  const time = async (name: string) => {
    let fastest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 20; i += 1) {
      const start = performance.now();
      allowed(await decide(room, ana, { callId: `${name}_${i}` }));
      fastest = Math.min(fastest, performance.now() - start);
    }
    return fastest;
  };
  const empty = await time('a');
  // Copies of the last event. The trigger that checks each one would take most of the time.
  const db = room.raw();
  const trigger = db.prepare("select sql from sqlite_schema where name = 'events_insert'").get();
  db.exec(`begin; drop trigger events_insert;
    with recursive n (i) as (select 1 union all select i + 1 from n where i < 20000)
    insert into events (body) select json_set(body, '$.event_id', 'e_many_' || i)
    from n, (select body from events order by seq desc limit 1);
    ${trigger?.['sql']}; commit`);
  // Under load that takes longer than an idle connection lasts. Both ends have to notice before the next request.
  await new Promise((done) => setTimeout(done, 50));
  const full = await time('b');
  assert.ok(full < 5 * empty + 25, `${empty} ms, then ${full} ms`);
});

// The decisions of D-112 that came after the first tests.

test('an approval is not for another call with the same id', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  addApprovals(room, approval('p_1', ana, edit(CI)));
  allowed(await decide(room, ana, execute(CI)), 'p_1');
  const other = { ...execute(CI), callHash: hash('b') };
  denied(await decide(room, ana, other), isProtected('call_1', CI));
  denied(await decide(room, ana, other), isProtected('call_1', CI), 'a second time');
  allowed(await decide(room, ana, execute(CI)), 'p_1');
});

test('a folder above a protected path is protected, but not from reading', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const protectedPaths = ['docs/secret/a.md'];
  room.store().write((tx) => tx.saveSettings({ ...SETTINGS, protectedPaths }));
  addLease(room, ana, 's_ana', ['l_1', 1, '**']);
  const leases = [{ leaseId: 'l_1', fence: 1 }];
  const paths = ['docs', 'docs/open'];
  for (const action of ['write', 'execute'] as const) {
    const answer = await decide(room, ana, { action, paths, leases }, as('s_ana'));
    denied(answer, isProtected('call_1', 'docs'), action);
  }
  allowed(await decide(room, ana, { paths }));
});

test('an unresolved actor comes before the content, and ends nothing that ran out', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  addLease(room, ana, 's_ana', ['l_1', 1, 'src/**'], { expiresAt: at(60) });
  moveTo(room, 60);
  const before = dump(room.raw());
  const bad = { command: 'x' } as object;
  denied(await decide(room, ana, bad, as('s_none')), unresolved('unknown-session'));
  denied(await decide(room, ana, {}, as('s_ana', 'b_1')), unresolved('unknown-subagent'));
  assert.deepEqual(dump(room.raw()), before);
});

test('the record of a denial names no lease and no approval', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  addLease(room, ana, 's_ana', ['l_1', 1, '**']);
  addApprovals(room, approval('p_1', ana, edit(CI)));
  const leases = [{ leaseId: 'l_1', fence: 1 }];
  const asked = { ...write(CI), destructive: 'delete-files', leases } as const;
  const [recorded, ...rest] = await added(room, async () =>
    denied(await decide(room, ana, asked, as('s_ana')), noApproval('none')),
  );
  assert.ok(recorded?.kind === 'tool.decided');
  assert.deepEqual([recorded.data.leaseIds, recorded.data.approvalId, rest], [[], null, []]);
});
