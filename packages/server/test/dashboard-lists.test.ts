/** KC-137. The dashboard's tasks, handoffs and activity: what the API gives this person, page by page (D-125). */
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';

import {
  CLIENT_NAMES,
  type Endpoint,
  type Failure,
  type Handoff,
  type HumanPrincipal,
  type Id,
  type MemberSummary,
  ROLES,
  TASK_STATES,
  type Task,
} from '@koalacode/core';

import {
  ACTIVITY,
  all,
  type Browser,
  browser,
  changesNothing,
  type Element,
  everyRole,
  failureIn,
  HANDOFFS,
  items,
  type Page,
  page,
  plain,
  refusedPage,
  STYLE,
  signedIn,
  signedOut,
  TASKS,
  textOf,
  wordsOf,
} from './dashboard-helpers.ts';
import {
  accept,
  act,
  addLease,
  as,
  did,
  forgotten,
  handOff,
  newTeam,
  nudge,
  report,
  send,
  type Team,
} from './decide-helpers.ts';
import { at, type NewEvent } from './helpers.ts';
import { events, joined, newRoom, ok, type Person, type Room } from './http-helpers.ts';

const LISTS = [TASKS, HANDOFFS, ACTIVITY];
const human = ({ id }: Pick<Person, 'id'>): HumanPrincipal => `human:${id}`;

const task = (id: Id, by: Pick<Person, 'id'>, over: Partial<Task> = {}): Task => ({
  ...{ id, createdBy: human(by), onBehalfOf: human(by), createdAt: at(0), updatedAt: at(0) },
  ...{ title: `Title of ${id}`, text: '', state: 'open', assigneeId: null, globs: [] },
  ...{ branch: null, ...over },
});
const handoff = (id: Id, by: Pick<Person, 'id'>, over: Partial<Handoff> = {}): Handoff => ({
  ...{ id, createdBy: human(by), onBehalfOf: human(by), createdAt: at(0), state: 'open' },
  ...{ to: { memberId: by.id, client: null }, channel: 'shared', draftedBy: 'member' },
  ...{ done: `Done in ${id}`, remaining: `Left in ${id}`, openQuestions: `Asked in ${id}` },
  ...{ taskId: null, branch: null, commit: null, worktree: null, leaseIds: [] },
  acceptedAt: over.state === 'accepted' ? at(0) : null,
  ...over,
});
const addTasks = (room: Room, ...list: Task[]): void =>
  room.store().write((tx) => {
    for (const each of list) tx.memory.addTask(each);
  });
const addHandoffs = (room: Room, ...list: Handoff[]): void =>
  room.store().write((tx) => {
    for (const each of list) tx.memory.addHandoff(each);
  });

const nameIn = (members: MemberSummary[], id: Id): string =>
  members.find((member) => member.id === id)?.name ?? 'a member who is not active';
const isPrivate = (item: Element): boolean => /\bprivate\b/i.test(wordsOf(item));
/** The exact times in it, in the order of the page. */
const timesIn = (item: Element) => all(item, 'time').map(({ attrs }) => attrs['datetime']);
const holds = (item: Element, texts: (string | null)[], hint: string): void => {
  for (const text of texts) assert.ok(textOf(item).includes(plain(text ?? '')), `${hint}: ${text}`);
};

/** The path and the query of the link to older items, if there is one. */
function olderIn({ root }: Page): string | null {
  const [found, ...more] = all(root, 'a').filter((each) => /^older\b/i.test(textOf(each)));
  assert.equal(more.length, 0, 'one link');
  return found === undefined ? null : (found.attrs['href'] ?? assert.fail('no address'));
}

/** What the pages show, one list for each, going on with "Older". */
async function follow(web: Browser, path: string, read: (item: Element) => string) {
  const pages: string[][] = [];
  for (let next: string | null = path; next !== null; ) {
    assert.ok(pages.length < 10, 'it never ends');
    const shown: Page = await page(web, next);
    pages.push(items(shown).map(read));
    next = olderIn(shown);
    if (next !== null) assert.equal(next.split('?')[0], path.split('?')[0]);
  }
  return pages;
}

test('someone who is not signed in sees none of the lists', async (t) => {
  const web = browser(await newRoom(t));
  for (const path of [...LISTS, `${TASKS}?x=1`]) signedOut(await web.get(path), path);
});

// What a page shows.

async function withEverything(t: TestContext) {
  const { room, people } = await everyRole(t);
  const { ana, ben, kim } = room;
  const zoe = await forgotten(room);
  addTasks(
    room,
    task('t_1', ana, { assigneeId: ben.id, globs: ['src/api/**', 'docs/a.md'], branch: 'fix/api' }),
    task('t_2', ben, { state: 'in-progress', assigneeId: kim.id, text: 'Return 409.' }),
    task('t_3', ben, { state: 'done', assigneeId: zoe.id }),
    task('t_4', ana, { state: 'dropped' }),
  );
  const where = { branch: 'fix/hand', commit: '3f2a9c1', worktree: 'harbour-t1' };
  const secret = {
    channel: 'private',
    done: 'wombat',
    remaining: 'bilby',
    openQuestions: 'numbat',
  };
  addHandoffs(
    room,
    handoff('h_1', ana, { to: { memberId: ben.id, client: 'claude-code' }, ...where }),
    handoff('h_2', zoe, { to: { memberId: kim.id, client: 'codex' }, state: 'accepted' }),
    handoff('h_3', ben, { to: { memberId: zoe.id, client: null } }),
    handoff('h_4', ana, { to: { memberId: ben.id, client: null }, ...secret } as Partial<Handoff>),
  );
  ok(await handOff(room, ana, ben, { channel: 'private' }));
  ok(await send(room, ana, 's_quiet', report('ce_1')));
  ok(await nudge(room, ana, ben));
  return { room, people };
}

test('tasks have the title, text, state, assignee, paths and branch, for every role', async (t) => {
  const { room, people } = await withEverything(t);
  for (const role of ROLES) {
    const { items: tasks } = await did(room, people[role], 'GET /v1/tasks');
    const { members } = await did(room, people[role], 'GET /v1/status');
    assert.equal(tasks.length, 4);
    const shown = await page(await signedIn(room, people[role]), TASKS);
    const found = items(shown);
    assert.equal(found.length, tasks.length, role);
    for (const [index, { title, text, state, assigneeId, globs, branch }] of tasks.entries()) {
      const item = found[index] ?? assert.fail();
      const who = assigneeId === null ? '' : nameIn(members, assigneeId);
      holds(item, [title, text, who, ...globs, branch], `${role}, ${title}`);
      assert.match(wordsOf(item), new RegExp(`\\b${state.replace('-', '[ -]')}\\b`, 'i'), role);
    }
    assert.doesNotMatch(wordsOf(shown.root), /\b(?:null|undefined|m_\w+)\b|\[object/);
    assert.equal(olderIn(shown), null);
  }
});

test('handoffs have both people, the client, the state, the notes and the place, for every role', async (t) => {
  const { room, people } = await withEverything(t);
  for (const role of ROLES) {
    const { items: handoffs } = await did(room, people[role], 'GET /v1/handoffs');
    const { members } = await did(room, people[role], 'GET /v1/status');
    assert.equal(handoffs.length, role === 'viewer' ? 3 : 5);
    const shown = await page(await signedIn(room, people[role]), HANDOFFS);
    const found = items(shown);
    assert.equal(found.length, handoffs.length, role);
    for (const [index, each] of handoffs.entries()) {
      const item = found[index] ?? assert.fail();
      const { onBehalfOf, to, done, remaining, openQuestions, branch, commit, worktree } = each;
      const names = [onBehalfOf.slice('human:'.length), to.memberId];
      const client = to.client === null ? '' : CLIENT_NAMES[to.client];
      const texts = [done, remaining, openQuestions, branch, commit, worktree, client];
      const hint = `${role}, ${each.id}`;
      holds(item, [...names.map((id) => nameIn(members, id)), ...texts], hint);
      assert.equal(/\baccepted\b/i.test(wordsOf(item)), each.state === 'accepted', hint);
      assert.equal(isPrivate(item), each.channel === 'private', hint);
    }
    assert.doesNotMatch(wordsOf(shown.root), /\b(?:null|undefined|m_\w+)\b|\[object/);
  }
});

test('activity is what GET /v1/events gives, newest first, for every role', async (t) => {
  const { room, people } = await withEverything(t);
  let hidden = 0;
  for (const role of ROLES) {
    const query = '?order=newest&limit=50';
    const web = await signedIn(room, people[role]);
    const shown = items(await page(web, ACTIVITY));
    const { items: log } = await did(room, people[role], 'GET /v1/events', { query });
    const { members } = await did(room, people[role], 'GET /v1/status');
    assert.equal(shown.length, log.length, role);
    for (const [index, { ts, on_behalf_of, channel, kind }] of log.entries()) {
      const item = shown[index] ?? assert.fail();
      assert.equal(timesIn(item)[0], ts, kind);
      holds(item, [nameIn(members, on_behalf_of.slice('human:'.length))], `${role}, ${kind}`);
      assert.equal(isPrivate(item), channel === 'private', `${role}, ${kind}`);
    }
    hidden += events(room).length - log.length;
  }
  assert.ok(hidden > 0, 'some events are not for everyone');
});

test('a list with nothing in it says so', async (t) => {
  const room = await newRoom(t);
  const web = await signedIn(room, room.owner);
  const first = events(room)[0]?.event_id;
  for (const path of [TASKS, `${TASKS}?state=done`, HANDOFFS, `${ACTIVITY}?after=${first}`]) {
    const shown = await page(web, path);
    assert.equal(items(shown).length, 0, path);
    const main = wordsOf(all(shown.root, 'main')[0] ?? assert.fail(), 'nav');
    assert.match(main, /\b(?:no|nobody|nothing|none)\b[^.]*\./i, path);
  }
});

test('text keeps its line breaks', async (t) => {
  const room = await newTeam(t);
  const { ana } = room;
  const lines = 'first line\nsecond line';
  addTasks(room, task('t_1', ana, { text: lines }));
  addHandoffs(room, handoff('h_1', ana, { done: lines, remaining: lines, openQuestions: lines }));
  const web = await signedIn(room, ana);
  const { text: css } = await web.get(STYLE);
  const written = (node: Element | string): string => {
    if (typeof node === 'string') return node;
    return node.tag === 'br' ? '\n' : node.children.map(written).join('');
  };
  /** A line break in the HTML shows only in an element whose style keeps it. */
  const isKept = (node: Element): boolean => {
    if (node.tag === 'pre' || all(node, 'br').length > 0) return true;
    const names = [node.tag, ...(node.attrs['class'] ?? '').split(' ').map((name) => `.${name}`)];
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].some(
      ([, selectors = '', rules = '']) =>
        /white-space:\s*(?:pre|break-spaces)/.test(rules) &&
        selectors.split(',').some((each) =>
          names.includes(
            each
              .trim()
              .split(/[\s>]+/)
              .at(-1) ?? '',
          ),
        ),
    );
  };
  for (const [path, count] of [
    [TASKS, 1],
    [HANDOFFS, 3],
  ] as const) {
    const [item = assert.fail()] = items(await page(web, path));
    assert.equal(written(item).split(lines).length - 1, count, path);
    const around = [item, ...all(item)].filter((node) => written(node).includes(lines));
    assert.ok(around.some(isKept), `${path}: the style keeps the line break`);
  }
});

// Pages of a list.

const BRANCH = 'fix/a b&state=done+ü';

test('"Older" keeps the filter and reaches every item once, 50 at a time', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const pad = (index: number) => String(index).padStart(3, '0');
  const all_ = Array.from({ length: 101 }, (_, index) => index);
  // Between the tasks of the filter are 50 others.
  addTasks(
    room,
    ...all_.flatMap((index) => [
      task(`t_a${pad(index)}`, ana, { branch: BRANCH }),
      ...(index < 50 ? [task(`t_b${pad(index)}`, ana, { state: 'done' })] : []),
    ]),
  );
  addHandoffs(
    room,
    ...all_.map((index) =>
      handoff(`h_a${pad(index)}`, ana, index % 2 ? { state: 'accepted' } : {}),
    ),
  );
  const web = await signedIn(room, ben);
  const ids = (item: Element) => /\b[th]_[ab]\d{3}\b/.exec(wordsOf(item))?.[0] ?? 'none';
  const newest = (letter: string, list: number[]) =>
    list.map((i) => `${letter}${pad(i)}`).reverse();
  const cases: [string, number[], string[]][] = [
    [
      `${TASKS}?${new URLSearchParams({ state: 'open', branch: BRANCH })}`,
      [50, 50, 1],
      newest('t_a', all_),
    ],
    [`${TASKS}?state=done`, [50], newest('t_b', all_.slice(0, 50))],
    [
      `${HANDOFFS}?state=open`,
      [50, 1],
      newest(
        'h_a',
        all_.filter((index) => index % 2 === 0),
      ),
    ],
    [HANDOFFS, [50, 50, 1], newest('h_a', all_)],
  ];
  for (const [path, sizes, expected] of cases) {
    const pages = await follow(web, path, ids);
    assert.deepEqual(
      pages.map(({ length }) => length),
      sizes,
      path,
    );
    assert.deepEqual(pages.flat(), expected, path);
  }
  // The page's own fields come a second time, and the API refuses that.
  const own: [string, string][] = [
    ...LISTS.map((path): [string, string] => [`${path}?limit=100`, 'limit']),
    [`${ACTIVITY}?order=oldest`, 'order'],
  ];
  for (const [path, field] of own) {
    const params = { field, problem: 'not-allowed' } as const;
    refusedPage(await web.get(path), { code: 'invalidInput', params }, path);
  }
});

test('"Older" reaches every event that this person sees once', async (t) => {
  const room = await newTeam(t);
  const { ana, ben, owner } = room;
  const total = 150;
  for (let index = events(room).length; index < total; index += 1) {
    room.clock.now = new Date(at(index));
    room.store().write((tx) => {
      tx.append({
        ...{ event_id: `e_${index}`, actor_id: 'agent:codex:s_ana', on_behalf_of: human(ana) },
        ...{ causation_id: null, correlation_id: 'unknown', client: 'codex', model: 'unknown' },
        ...{ channel: index % 3 === 0 ? 'private' : 'shared', kind: 'turn.ended', data: {} },
      } as unknown as NewEvent);
    });
  }
  const webs: [Person, Browser][] = [];
  for (const person of [owner, ben]) webs.push([person, await signedIn(room, person)]);
  assert.equal(events(room).length, total);
  for (const [person, web] of webs) {
    const seen = events(room).filter(({ channel }) => person === owner || channel === 'shared');
    const pages = await follow(web, ACTIVITY, (item) => timesIn(item)[0] ?? 'none');
    assert.deepEqual(pages.flat(), seen.map(({ ts }) => ts).reverse());
    assert.ok(pages.slice(0, -1).every(({ length }) => length === 50));
    assert.ok((pages.at(-1) ?? []).length > 0, 'no empty page at the end');
  }
});

// The query.

test('the links of the tasks filter by state, and the one in use is marked', async (t) => {
  const room = await newTeam(t);
  addTasks(room, ...TASK_STATES.map((state) => task(`t_${state}`, room.ana, { state })));
  const web = await signedIn(room, room.kim);
  for (const filter of [null, ...TASK_STATES]) {
    const shown = await page(web, filter === null ? TASKS : `${TASKS}?state=${filter}`);
    const links = all(shown.root, 'a').filter(({ attrs }) =>
      attrs['href']?.startsWith(`${TASKS}?state=`),
    );
    assert.deepEqual(
      links.map(({ attrs }) => attrs['href']).sort(),
      TASK_STATES.map((state) => `${TASKS}?state=${state}`).sort(),
    );
    const current = links.filter(({ attrs }) => attrs['aria-current'] !== undefined);
    assert.deepEqual(
      current.map(({ attrs }) => [
        attrs['href'],
        /^(?:page|true)$/.test(attrs['aria-current'] ?? ''),
      ]),
      filter === null ? [] : [[`${TASKS}?state=${filter}`, true]],
    );
    assert.equal(items(shown).length, filter === null ? TASK_STATES.length : 1);
  }
});

test('a query that the API refuses gets a page with its words and status', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const dan = await joined(room, 'dan');
  const { id: hidden } = ok(await handOff(room, ana, ben, { channel: 'private' }));
  const posted = events(room).at(-1)?.event_id;
  const cases: [string, Endpoint, string, Failure['code']][] = [
    [TASKS, 'GET /v1/tasks', '?state=pending', 'invalidInput'],
    [TASKS, 'GET /v1/tasks', '?state=', 'invalidInput'],
    [TASKS, 'GET /v1/tasks', '?state=open&state=open', 'invalidInput'],
    [TASKS, 'GET /v1/tasks', '?assigneeId=a.b', 'invalidInput'],
    [TASKS, 'GET /v1/tasks', '?x=1', 'invalidInput'],
    [TASKS, 'GET /v1/tasks', '?cursor=a%20b', 'invalidInput'],
    [TASKS, 'GET /v1/tasks', '?cursor=t_none', 'notFound'],
    [HANDOFFS, 'GET /v1/handoffs', '?state=done', 'invalidInput'],
    [HANDOFFS, 'GET /v1/handoffs', '?to=them', 'invalidInput'],
    [HANDOFFS, 'GET /v1/handoffs', '?x=1', 'invalidInput'],
    [HANDOFFS, 'GET /v1/handoffs', `?cursor=${hidden}`, 'notFound'],
    [ACTIVITY, 'GET /v1/events', '?x=1', 'invalidInput'],
    [ACTIVITY, 'GET /v1/events', '?cursor=e_1', 'invalidInput'],
    [ACTIVITY, 'GET /v1/events', '?after=a.b', 'invalidInput'],
    [ACTIVITY, 'GET /v1/events', '?after=e_none', 'notFound'],
    [ACTIVITY, 'GET /v1/events', `?after=${posted}`, 'notFound'],
  ];
  const web = await signedIn(room, dan);
  for (const [path, endpoint, query, code] of cases) {
    const failure = failureIn(await act(room, dan, endpoint, { query }));
    assert.equal(failure.code, code, path + query);
    refusedPage(await web.get(path + query), failure, path + query);
  }
});

// What it doesn't do.

test('showing the lists changes nothing in the room', async (t) => {
  const room: Team = await newTeam(t);
  const { ana, ben } = room;
  addLease(room, ana, 's_ana', ['l_1', 1, 'src/**']);
  addTasks(room, task('t_1', ana, { assigneeId: ben.id }));
  const { id } = ok(await handOff(room, ana, ben, { leaseIds: ['l_1'] }, as('s_ana')));
  ok(await nudge(room, ana, ben));
  const web = await signedIn(room, ben);
  await changesNothing(room, async () => {
    for (const path of LISTS) {
      await page(web, path);
      await web.get(`${path}?x=1`);
    }
  });
  const { openHandoffs, unreadNudges } = await did(room, ben, 'GET /v1/status');
  assert.deepEqual([openHandoffs, unreadNudges], [1, 1]);
  ok(await accept(room, ben, id));
});
