/** KC-119. The goal, decisions and tasks over HTTP, every list, redaction, and what the database refuses (D-115). */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { type Failure, type Id, LIMITS, type RequestOf, type Task } from '@koalacode/core';

import {
  accept,
  act,
  added,
  allRefused,
  as,
  claim,
  deeds,
  did,
  forgotten,
  handOff,
  kinds,
  type Listed,
  leasesOf,
  markRead,
  moveTo,
  newTeam,
  nudge,
  page,
  type Team,
} from './decide-helpers.ts';
import { at, databaseRefuses, dump, insert, row } from './helpers.ts';
import {
  type Answer,
  atOnce,
  events,
  invalid,
  invited,
  noItem,
  ok,
  type Person,
  refused,
  secret,
} from './http-helpers.ts';

type Change = RequestOf<'PATCH /v1/tasks/{id}'>;

const newTask = (room: Team, by: Person, over: Partial<RequestOf<'POST /v1/tasks'>> = {}) =>
  did(room, by, 'POST /v1/tasks', { body: { title: 'A task', ...over } });
const patch = (room: Team, by: Person, id: Id, body: Change, headers = as()) =>
  act(room, by, 'PATCH /v1/tasks/{id}', { id, body, headers });
const taskOf = async (room: Team, id: Id): Promise<Task> => {
  const { items } = await did(room, room.kim, 'GET /v1/tasks');
  return items.find((task) => task.id === id) ?? assert.fail(id);
};
const taken = (taskId: Id, assigneeName: string): Failure => ({
  code: 'alreadyClaimed',
  params: { taskId, assigneeName },
});

test('the goal is one text that every role reads and an editor replaces', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim, owner } = room;
  const everyone = [owner, ana, ben, kim];
  for (const person of everyone) {
    assert.deepEqual(await did(room, person, 'GET /v1/goal'), { goal: null });
  }
  const cases = [
    [ana, as('s_ana', 'a_1'), 'subagent:codex:a_1', 'shared', 'Ship the first page.'],
    [owner, as(), `human:${owner.id}`, 'shared', 'Ship the second page now.'],
    // Everyone reads the goal, so also that a private session set it (D-116, 8).
    [ana, as('s_quiet'), 'agent:codex:s_quiet', 'shared', 'Ship\nit.'],
  ] as const;
  for (const [index, [person, headers, createdBy, channel, text]] of cases.entries()) {
    moveTo(room, index);
    const onBehalfOf = `human:${person.id}` as const;
    const goal = { createdBy, onBehalfOf, createdAt: at(index), text };
    const log = await added(room, async () => {
      assert.deepEqual(await did(room, person, 'PUT /v1/goal', { headers, body: { text } }), {
        goal,
      });
    });
    const data = { characters: text.length };
    assert.deepEqual(deeds(log), [[createdBy, onBehalfOf, channel, 'goal.set', data]]);
    for (const reader of everyone) {
      assert.deepEqual(await did(room, reader, 'GET /v1/goal'), { goal });
    }
  }
  assert.equal(JSON.stringify(dump(room.raw())).includes('second page'), false, 'the old goal');
});

test('a decision is recorded once, and another one can replace it', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const body = { title: 'Use UTC', text: 'Everywhere.' };
  const onBehalfOf = `human:${ana.id}` as const;
  const first = await did(room, ana, 'POST /v1/decisions', { headers: as('s_ana'), body });
  const { id, ...rest } = first;
  assert.deepEqual(rest, {
    ...{ createdBy: 'agent:codex:s_ana', onBehalfOf, createdAt: at(0) },
    ...{ ...body, supersedes: null },
  });
  moveTo(room, 1);
  const log = await added(room, async () => {
    const second = await did(room, ben, 'POST /v1/decisions', {
      body: { ...body, supersedes: id },
    });
    assert.equal(second.supersedes, id);
    const { items } = await did(room, room.kim, 'GET /v1/decisions');
    assert.deepEqual(items, [second, first]);
  });
  const by = [`human:${ben.id}`, `human:${ben.id}`, 'shared', 'decision.recorded'];
  const { ids } = await page(room, ana, 'GET /v1/decisions');
  assert.deepEqual(deeds(log), [[...by, { decisionId: ids[0], supersedes: id }]]);
  const task = await newTask(room, ana);
  await allRefused(
    room,
    ['d_none', task.id].map((supersedes) => [
      supersedes,
      () => act(room, ana, 'POST /v1/decisions', { body: { ...body, supersedes } }),
      noItem,
    ]),
  );
});

test('a new task is open, and names a member who is not forgotten', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const me = `human:${ana.id}` as const;
  const { id: waiting } = await invited(room, 'yan');
  const { id: gone } = await forgotten(room);
  const none = { text: '', globs: [], assigneeId: null };
  const full = { text: 'Return 409.', globs: ['src/api/**', 'a.ts'], assigneeId: ben.id };
  for (const [sent, expected] of [
    [{}, none],
    [full, full],
    [{ assigneeId: waiting }, { ...none, assigneeId: waiting }],
  ] as const) {
    const log = await added(room, async () => {
      const task = await newTask(room, ana, { ...sent, globs: [...(sent.globs ?? [])] });
      const { id, ...rest } = task;
      assert.deepEqual(rest, {
        ...{ createdBy: me, onBehalfOf: me, createdAt: at(0), updatedAt: at(0) },
        ...{ title: 'A task', state: 'open', branch: null, ...expected },
      });
      assert.deepEqual(await taskOf(room, id), task);
    });
    const { ids } = await page(room, ana, 'GET /v1/tasks');
    const { taskId, assigneeId } = (log[0]?.data ?? {}) as { taskId: Id; assigneeId: Id | null };
    assert.ok(ids.includes(taskId));
    assert.equal(assigneeId, expected.assigneeId);
    assert.deepEqual(kinds(log), ['task.created']);
  }
  const create = (assigneeId: Id) => () =>
    act(room, ana, 'POST /v1/tasks', { body: { title: 'A task', assigneeId } });
  await allRefused(room, [
    ['an unknown member', create('m_none'), noItem],
    ['a forgotten member', create(gone), noItem],
  ]);
});

test('a task changes only where a sent value differs', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const globs = ['a.ts', 'b.ts'];
  let task = await newTask(room, ana, { globs });
  const claimed: Change = { assigneeId: ben.id, expectedAssigneeId: null };
  const cases: [Change, (keyof Change)[]][] = [
    [{ title: 'Another' }, ['title']],
    [{ text: 'More.' }, ['text']],
    [{ state: 'in-progress' }, ['state']],
    [{ globs: ['a.ts'] }, ['globs']],
    [{ branch: 'topic' }, ['branch']],
    [claimed, ['assigneeId']],
    [{ title: 'Another', state: 'done', text: 'More.', branch: null }, ['branch', 'state']],
    [{ assigneeId: null, expectedAssigneeId: ben.id }, ['assigneeId']],
  ];
  for (const [index, [body, changed]] of cases.entries()) {
    moveTo(room, index + 1);
    const { expectedAssigneeId: _expected, ...values } = body;
    task = { ...task, ...values, updatedAt: at(index + 1) } as Task;
    const log = await added(room, async () => {
      assert.deepEqual(ok(await patch(room, ben, task.id, body, as('s_ben'))), task);
    });
    assert.equal(log.length, 1);
    const [actor, , , kind, data] = deeds(log)[0] ?? [];
    const { changed: told, ...rest } = data as { changed: string[] };
    assert.deepEqual([actor, kind], ['agent:codex:s_ben', 'task.changed']);
    assert.deepEqual(told.toSorted(), changed);
    assert.deepEqual(rest, { taskId: task.id, assigneeId: task.assigneeId });
  }
  moveTo(room, 100);
  const before = dump(room.raw());
  const same: Change = { title: task.title, globs: task.globs, state: task.state };
  for (const body of [{}, same, { assigneeId: null, expectedAssigneeId: null }]) {
    assert.deepEqual(ok(await patch(room, ana, task.id, body)), task, JSON.stringify(body));
  }
  assert.deepEqual(dump(room.raw()), before, 'nothing is recorded');
  assert.deepEqual(await taskOf(room, task.id), task);
  await allRefused(room, [
    ['an unknown task', () => patch(room, ana, 't_none', { title: 'x' }), noItem],
  ]);
});

test('a task that someone has is only passed on by who knows that', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const { id: gone } = await forgotten(room);
  const { id } = await newTask(room, owner, { assigneeId: ana.id });
  const give = (assigneeId: Id | null, expectedAssigneeId: Id | null, over: Change = {}) =>
    patch(room, ben, id, { assigneeId, expectedAssigneeId, ...over });
  await allRefused(room, [
    ['thought it was free', () => give(ben.id, null), taken(id, 'ana')],
    ['with another change', () => give(ben.id, owner.id, { title: 'x' }), taken(id, 'ana')],
    ['who has it already', () => give(ana.id, null), taken(id, 'ana')],
    ['to nobody', () => give(null, ben.id), taken(id, 'ana')],
    ['before the new one is looked up', () => give('m_none', null), taken(id, 'ana')],
    ['to an unknown member', () => give('m_none', ana.id, { title: 'x' }), noItem],
    ['to a forgotten member', () => give(gone, ana.id), noItem],
  ]);
  assert.equal(ok(await give(ben.id, ana.id)).assigneeId, ben.id);
  assert.equal(ok(await give(null, ben.id)).assigneeId, null);
  assert.equal(ok(await give(ben.id, ana.id)).assigneeId, ben.id, 'free in the meantime');
});

test('a viewer can have a task, and it can be taken from them', async (t) => {
  const room = await newTeam(t);
  const { ana, kim } = room;
  const { id, assigneeId } = await newTask(room, ana, { assigneeId: kim.id });
  assert.equal(assigneeId, kim.id);
  const give = (to: Id, from: Id) =>
    patch(room, ana, id, { assigneeId: to, expectedAssigneeId: from });
  assert.equal(ok(await give(ana.id, kim.id)).assigneeId, ana.id);
  assert.equal(ok(await give(kim.id, ana.id)).assigneeId, kim.id);
  assert.equal((await taskOf(room, id)).assigneeId, kim.id);
});

test('two people race for a task, and one of them gets it', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const { id } = await newTask(room, room.owner);
  const log = await added(room, async () => {
    const answers = await atOnce(
      [ana, ben].map(({ id: assigneeId, token }) => ({
        ...{ room, method: 'PATCH', path: `/v1/tasks/${id}`, token, headers: as() },
        body: { assigneeId, expectedAssigneeId: null },
      })),
    );
    assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
    const { assigneeId } = await taskOf(room, id);
    const [winner, loser] = answers[0]?.status === 200 ? [ana, answers[1]] : [ben, answers[0]];
    assert.equal(assigneeId, winner.id);
    refused(loser ?? assert.fail(), taken(id, winner === ana ? 'ana' : 'ben'));
  });
  assert.deepEqual(kinds(log), ['task.changed']);
});

test('a claim names any task, and does not assign it', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const task = await newTask(room, ben, { assigneeId: ben.id });
  const lease = ok(await claim(room, ana, as('s_ana'), ['a.ts'], { taskId: task.id }));
  assert.equal(lease.taskId, task.id);
  assert.deepEqual(await leasesOf(room, ben), [lease]);
  assert.deepEqual(await taskOf(room, task.id), task);
  assert.equal(ok(await claim(room, ana, as('s_ana'), ['b.ts'])).taskId, null);
});

/** Adds one item to each list, all of ana, and to ben. */
const ADD: [Listed, (room: Team, name: string) => Promise<{ id: Id }>][] = [
  [
    'GET /v1/decisions',
    (room, title) => did(room, room.ana, 'POST /v1/decisions', { body: { title, text: '' } }),
  ],
  ['GET /v1/tasks', (room, title) => newTask(room, room.ana, { title })],
  ['GET /v1/handoffs', async (room) => ok(await handOff(room, room.ana, room.ben))],
  ['GET /v1/nudges', async (room, text) => ok(await nudge(room, room.ana, room.ben, { text }))],
];
for (const [list, add] of ADD) {
  test(`${list}: newest first, in pages`, async (t) => {
    const room = await newTeam(t);
    const { ana, ben } = room;
    assert.deepEqual(await did(room, ben, list), { items: [], nextCursor: null });
    const ids: Id[] = [];
    for (let index = 0; index < 5; index += 1) {
      moveTo(room, index);
      ids.unshift((await add(room, `n${index}`)).id);
    }
    const [e = '', d = '', c = '', b = '', a = ''] = ids;
    for (const person of [ana, ben]) {
      assert.deepEqual(await page(room, person, list), { ids, nextCursor: null });
    }
    const pages: [string, Id[], Id | null][] = [
      ['?limit=2', [e, d], d],
      [`?limit=2&cursor=${d}`, [c, b], b],
      [`?limit=2&cursor=${b}`, [a], null],
      [`?limit=2&cursor=${c}`, [b, a], null],
      [`?cursor=${a}`, [], null],
      ['?limit=5', ids, null],
    ];
    for (const [query, expected, nextCursor] of pages) {
      assert.deepEqual(await page(room, ben, list, query), { ids: expected, nextCursor }, query);
    }
    refused(await act(room, ben, list, { query: '?cursor=x_none' }), noItem);

    // Up to the largest page, all in one moment. None is missing or comes twice.
    for (let count = 5; count <= LIMITS.pageSize; count += 1) ids.push((await add(room, 'n')).id);
    const first = await page(room, ben, list);
    assert.equal(first.ids.length, LIMITS.pageSize);
    assert.equal(first.nextCursor, first.ids.at(-1));
    const second = await page(room, ben, list, `?cursor=${first.nextCursor}`);
    assert.deepEqual([...first.ids, ...second.ids].sort(), ids.toSorted());
    assert.equal(second.nextCursor, null);
  });
}

test('tasks are filtered by state and assignee, and a page goes on after a change', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim } = room;
  const ids: Id[] = [];
  for (const [index, assigneeId] of [ana.id, ben.id, ana.id, null].entries()) {
    moveTo(room, index);
    ids.push((await newTask(room, ana, assigneeId === null ? {} : { assigneeId })).id);
  }
  const [a = '', b = '', c = '', d = ''] = ids;
  ok(await patch(room, ana, a, { state: 'done' }));
  const cases: [string, Id[]][] = [
    ['?state=open', [d, c, b]],
    ['?state=done', [a]],
    ['?state=dropped', []],
    [`?assigneeId=${ana.id}`, [c, a]],
    [`?assigneeId=${ana.id}&state=open`, [c]],
    ['?assigneeId=m_none', []],
  ];
  for (const [query, expected] of cases) {
    const found = await page(room, kim, 'GET /v1/tasks', query);
    assert.deepEqual(found, { ids: expected, nextCursor: null }, query);
  }
  const first = await page(room, kim, 'GET /v1/tasks', '?state=open&limit=2');
  assert.deepEqual(first, { ids: [d, c], nextCursor: c });
  ok(await patch(room, ana, c, { state: 'dropped' }));
  const next = await page(room, kim, 'GET /v1/tasks', `?state=open&limit=2&cursor=${c}`);
  assert.deepEqual(next, { ids: [b], nextCursor: null });
});

test('everyone can read one task by its id', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, kim } = room;
  const { id } = await newTask(room, ana, { assigneeId: ben.id });
  const other = await newTask(room, ana);
  const changed = ok(await patch(room, ben, id, { state: 'in-progress', branch: 'one' }));
  const one = (person: Person, taskId: Id) =>
    act(room, person, 'GET /v1/tasks/{id}', { id: taskId });
  for (const person of [ana, ben, kim, room.owner]) {
    assert.deepEqual(ok(await one(person, id)), changed);
  }
  assert.deepEqual(ok(await one(kim, other.id)), other);
  refused(await one(ana, 't_none'), noItem);
  const swapped = id.replace(/[a-z]/gi, (letter) =>
    letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase(),
  );
  refused(await one(ana, swapped), noItem);
});

test('tasks are found by their exact branch, all of them', async (t) => {
  const room = await newTeam(t);
  const { ana, kim } = room;
  const secretBranch = `fix/${secret('kc')}`;
  const branches = ['fix/a b+ü', 'fix', 'fix/a b+ü', null, 'FIX', secretBranch];
  const ids: Id[] = [];
  for (const [index, branch] of branches.entries()) {
    moveTo(room, index);
    const { id } = await newTask(room, ana);
    if (branch !== null) ok(await patch(room, ana, id, { branch }));
    ids.push(id);
  }
  const [a = '', b = '', c = '', , e = '', f = ''] = ids;
  ok(await patch(room, ana, a, { state: 'done' }));
  const cases: [string, string, Id[]][] = [
    ['fix/a b+ü', '', [c, a]],
    ['fix/a b+ü', '&state=open', [c]],
    ['fix', '', [b]],
    ['FIX', '', [e]],
    ['fix/', '', []],
    ['a b+ü', '', []],
    [' fix', '', []],
    ['fix ', '', []],
    ['none', '', []],
    // It was stored without the secret, and the client only knows the real name.
    [secretBranch, '', [f]],
  ];
  for (const [branch, more, expected] of cases) {
    const query = `?branch=${encodeURIComponent(branch)}${more}`;
    const found = await page(room, kim, 'GET /v1/tasks', query);
    assert.deepEqual(found, { ids: expected, nextCursor: null }, query);
  }
});

test('a viewer writes nothing, but can mark a nudge as read', async (t) => {
  const room = await newTeam(t);
  const { ana, kim } = room;
  const task = await newTask(room, ana);
  const note = ok(await nudge(room, ana, kim));
  const role: Failure = {
    code: 'roleDenied',
    params: { reason: 'role', role: 'viewer', needs: ['owner', 'operator', 'contributor'] },
  };
  await allRefused(room, [
    ['goal', () => act(room, kim, 'PUT /v1/goal', { body: { text: 'x' } }), role],
    [
      'decision',
      () => act(room, kim, 'POST /v1/decisions', { body: { title: 'x', text: '' } }),
      role,
    ],
    ['new task', () => act(room, kim, 'POST /v1/tasks', { body: { title: 'x' } }), role],
    ['task', () => patch(room, kim, task.id, { title: 'x' }), role],
    ['handoff', () => handOff(room, kim, ana), role],
    ['accept', () => accept(room, kim, 'h_none'), role],
    ['nudge', () => nudge(room, kim, ana), role],
  ]);
  await markRead(room, kim, [note.id]);
});

test('each text can be as long as its limit, and no longer', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const task = await newTask(room, ana);
  const x = (length: number) => 'x'.repeat(length);
  const cases: [field: string, limit: number, send: (text: string) => Promise<Answer>][] = [
    ['text', 2000, (text) => act(room, ana, 'PUT /v1/goal', { body: { text } })],
    ['title', 120, (title) => act(room, ana, 'POST /v1/decisions', { body: { title, text: '' } })],
    ['text', 4000, (text) => act(room, ana, 'POST /v1/decisions', { body: { title: 'x', text } })],
    ['title', 120, (title) => act(room, ana, 'POST /v1/tasks', { body: { title } })],
    ['text', 4000, (text) => act(room, ana, 'POST /v1/tasks', { body: { title: 'x', text } })],
    ['title', 120, (title) => patch(room, ana, task.id, { title })],
    ['text', 4000, (text) => patch(room, ana, task.id, { text })],
    ['done', 4000, (done) => handOff(room, ana, ben, { done })],
    ['remaining', 4000, (remaining) => handOff(room, ana, ben, { remaining })],
    ['openQuestions', 4000, (openQuestions) => handOff(room, ana, ben, { openQuestions })],
    ['text', 500, (text) => nudge(room, ana, ben, { text })],
  ];
  for (const [field, limit, send] of cases) {
    ok(await send(x(limit)));
    await allRefused(room, [[field, () => send(x(limit + 1)), invalid(field, 'too-long')]]);
  }
});

test('a secret in any text is gone from the answer, the file and later reads', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const mark = '[redacted]';
  const fills = [...'BCDEFGHIJKLMNO'];
  const secrets: string[] = [];
  /** Another secret for each field. */
  const text = () => {
    const token = secret('kc', fills.shift() ?? assert.fail('too few'));
    secrets.push(token);
    return `with-${token}`;
  };
  const { goal } = await did(room, ana, 'PUT /v1/goal', { body: { text: text() } });
  const decision = await did(room, ana, 'POST /v1/decisions', {
    body: { title: text(), text: text() },
  });
  const made = await newTask(room, ana, { title: text(), text: text() });
  const body = { title: text(), text: text(), branch: text() };
  const task = ok(await patch(room, ana, made.id, body));
  const notes = { done: text(), remaining: text(), openQuestions: text() };
  const handoff = ok(await handOff(room, ana, ben, { ...notes, branch: text(), worktree: text() }));
  const note = ok(await nudge(room, ana, ben, { text: text() }));

  const marked = `with-${mark}`;
  const shown = [
    ...[goal.text, decision.title, decision.text, made.title, made.text],
    ...[task.title, task.text, task.branch, handoff.done, handoff.remaining],
    ...[handoff.openQuestions, handoff.branch, handoff.worktree, note.text],
  ];
  assert.deepEqual(
    shown,
    shown.map(() => marked),
  );
  assert.equal(secrets.length, shown.length);
  // A glob is refused instead (D-113, 10), and the search below covers this one too.
  const globs = [`src/${secret('kc', 'Z')}/**`];
  secrets.push(secret('kc', 'Z'));
  const refusal = invalid('globs[0]', 'bad-format');
  refused(await act(room, ana, 'POST /v1/tasks', { body: { title: 'x', globs } }), refusal);
  refused(await patch(room, ana, made.id, { globs }), refusal);
  assert.deepEqual(await did(room, ben, 'GET /v1/goal'), { goal });
  assert.deepEqual((await did(room, ben, 'GET /v1/decisions')).items, [decision]);
  assert.deepEqual((await did(room, ben, 'GET /v1/tasks')).items, [task]);
  assert.deepEqual((await did(room, ben, 'GET /v1/handoffs')).items, [handoff]);
  assert.deepEqual((await did(room, ben, 'GET /v1/nudges')).items, [note]);

  const files = [room.file, `${room.file}-wal`].filter((file) => existsSync(file));
  const kept = files.map((file) => readFileSync(file, 'latin1'));
  const told = [...room.answers.map((answer) => answer.text), JSON.stringify(events(room))];
  const all = [...kept, ...told, JSON.stringify(room.log)].join('\n');
  assert.ok(all.includes(marked));
  for (const each of secrets) assert.equal(all.includes(each.slice(3)), false);
});

test('the database keeps what was recorded, and what it names exists', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const [, , , [, addNudge] = assert.fail()] = ADD;
  const decision = await did(room, ana, 'POST /v1/decisions', { body: { title: 'x', text: '' } });
  const body = { title: 'y', text: '', supersedes: decision.id };
  ok(await act(room, ana, 'POST /v1/decisions', { body }));
  const task = await newTask(room, ana, { assigneeId: ben.id });
  const open = ok(await handOff(room, ana, ben, { taskId: task.id }));
  const accepted = ok(await handOff(room, ana, ben, { taskId: task.id }));
  ok(await accept(room, ben, accepted.id));
  const [unread, read] = [await addNudge(room, 'u'), await addNudge(room, 'r')];
  await markRead(room, ben, [read.id]);

  const raw = room.raw();
  const named: [string, string[]][] = [
    ['decisions', ['supersedes', 'on_behalf_of']],
    ['tasks', ['assignee_id', 'on_behalf_of']],
    ['handoffs', ['to_member_id', 'task_id', 'on_behalf_of']],
    ['nudges', ['to_member_id', 'on_behalf_of']],
  ];
  for (const [table, columns] of named) {
    const { seq: _seq, member_id: _member, ...values } = row(raw, table);
    insert(raw, table, { ...values, id: 'x_copy' });
    for (const column of columns) {
      const nobody = column === 'on_behalf_of' ? 'human:m_none' : 'x_none';
      const copy = { ...values, id: `x_${column}`, [column]: nobody };
      databaseRefuses({ raw }, (db) => insert(db, table, copy));
    }
  }
  const accepting = `state = 'accepted', accepted_at = '${at(9)}'`;
  const changes: [string, Id, string][] = [
    ['decisions', decision.id, "text = 'z'"],
    ['decisions', decision.id, "title = 'z'"],
    ['handoffs', open.id, "done = 'z'"],
    ['handoffs', open.id, `${accepting}, done = 'z'`],
    ['handoffs', open.id, "channel = 'private'"],
    ['handoffs', accepted.id, "state = 'open', accepted_at = null"],
    ['handoffs', accepted.id, accepting],
    ['nudges', unread.id, "text = 'z'"],
    ['nudges', unread.id, "channel = 'shared'"],
    ['nudges', read.id, 'read_at = null'],
    ['nudges', read.id, `read_at = '${at(9)}'`],
  ];
  const update = (table: string, id: Id, change: string) =>
    raw.prepare(`update ${table} set ${change} where id = ?`).run(id).changes;
  for (const [table, id, change] of changes) {
    databaseRefuses({ raw }, () => update(table, id, change));
  }
  assert.equal(update('handoffs', open.id, accepting), 1);
  assert.equal(update('nudges', unread.id, `read_at = '${at(9)}'`), 1);
});

test('lengths and changes are those of the redacted text', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  // Each secret becomes longer. Assembled, because it looks like one.
  const longer = (limit: number) => `${'password'}=abcd `.repeat(limit / 14).padEnd(limit, 'x');
  const stored = (limit: number) => `${'password'}=[redacted] `.repeat(limit).slice(0, limit);
  const fits = (text: string | null, limit: number) => {
    assert.equal(text?.length, limit);
    assert.equal(text?.includes('abcd'), false);
    assert.equal(text?.slice(0, 19), stored(19));
  };
  for (const [text, characters] of [
    [longer(LIMITS.goalText), LIMITS.goalText],
    ['\u{1f998}'.repeat(LIMITS.goalText), LIMITS.goalText],
    [`${'password'}=abcd`, 19],
  ] as const) {
    const log = await added(room, () => did(room, ana, 'PUT /v1/goal', { body: { text } }));
    assert.deepEqual(log[0]?.data, { characters });
    const { goal } = await did(room, ana, 'GET /v1/goal');
    assert.equal(Array.from(goal?.text ?? '').length, characters);
  }
  const { title, itemText, branch, worktree, nudgeText } = LIMITS;
  const texts = { title: longer(title), text: longer(itemText) };
  const decision = await did(room, ana, 'POST /v1/decisions', { body: texts });
  const made = await newTask(room, ana, texts);
  const change = { ...texts, branch: longer(branch) };
  const task = ok(await patch(room, ana, made.id, change));
  for (const item of [decision, made, task]) {
    fits(item.title, title);
    fits(item.text, itemText);
  }
  fits(task.branch, branch);
  const part = longer(itemText);
  const parts = { done: part, remaining: part, openQuestions: part };
  const names = { branch: longer(branch), worktree: longer(worktree) };
  const handoff = ok(await handOff(room, ana, ben, { ...parts, ...names }));
  for (const each of [handoff.done, handoff.remaining, handoff.openQuestions]) fits(each, itemText);
  fits(handoff.branch, branch);
  fits(handoff.worktree, worktree);
  fits(ok(await nudge(room, ana, ben, { text: longer(nudgeText) })).text, nudgeText);

  moveTo(room, 1);
  const log = await added(room, async () => {
    assert.deepEqual(ok(await patch(room, ana, made.id, change)), task, 'the same secrets again');
  });
  assert.deepEqual(log, []);
});
