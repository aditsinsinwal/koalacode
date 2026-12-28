/** KC-130. KC-137. The dashboard's pages: the same as the API shows, safe with hostile names, and usable by everyone. */
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';

import {
  type Approval,
  type Failure,
  type Handoff,
  type Id,
  ROLES,
  type Task,
} from '@koalacode/core';

import {
  ACTIVITY,
  APPROVALS,
  all,
  type Browser,
  browser,
  byId,
  changeMember,
  changesNothing,
  decisionPath,
  type Element,
  everyRole,
  failureIn,
  formsTo,
  HANDOFFS,
  HOME,
  link,
  nameOf,
  type Page,
  page,
  plain,
  redirected,
  refusedPage,
  SETTINGS,
  SIGN_IN,
  SIGN_OUT,
  STYLE,
  signedIn,
  TASKS,
  table,
  textOf,
} from './dashboard-helpers.ts';
import {
  addApprovals,
  added,
  addLease,
  approval,
  as,
  claim,
  deletion,
  did,
  edit,
  fate,
  handOff,
  moveTo,
  newTeam,
  setRule,
  settle,
  type Team,
} from './decide-helpers.ts';
import { at } from './helpers.ts';
import { HOUR, invited, newRoom, ok, type Person } from './http-helpers.ts';

const OPEN = { state: 'pending' } as const;
/** The text of a cell, and the exact times in it. */
const said = (cell: Element | undefined): string => {
  const node = cell ?? assert.fail('no such cell');
  return [textOf(node), ...all(node, 'time').map(({ attrs }) => attrs['datetime'])].join(' ');
};

// Who holds what.

test('who holds what is what GET /v1/status says, for every role', async (t) => {
  const { room, people } = await everyRole(t);
  const { ana, ben } = room;
  assert.deepEqual(table(await page(await signedIn(room, ana), HOME)).rows, [], 'nobody');
  addLease(room, ana, 's_ana', ['l_1', 1, 'src/api/**', 'docs/api.md']);
  addLease(room, ana, 's_quiet', ['l_2', 2, 'src/quiet/**'], { expiresAt: at(2 * HOUR) });
  addLease(room, ben, 's_ben', ['l_3', 3, 'src/ben/**'], { state: 'pending', reservedFor: ben.id });
  addLease(room, ben, 's_ben', ['l_4', 4, 'src/over/**'], { expiresAt: at(60) });
  moveTo(room, 60);
  for (const role of ROLES) {
    const { leases, members } = await did(room, people[role], 'GET /v1/status');
    assert.equal(leases.length, 3);
    const shown = await page(await signedIn(room, people[role]), HOME);
    const { heads, rows } = table(shown);
    const columns = [/^holder/i, /^paths?/i, /^state/i, /^(?:ends?|until)/i].map((name) => {
      const index = heads.findIndex((head) => name.test(head));
      return index === -1 ? assert.fail(`no column ${name}: ${heads}`) : index;
    });
    assert.equal(rows.length, leases.length, role);
    for (const { globs, memberId, state, expiresAt } of leases) {
      const row = rows.find((cells) => cells.some((cell) => textOf(cell).includes(globs[0] ?? '')));
      const [holder, paths, is, end] = columns.map((index) => said(row?.[index]));
      assert.ok(holder?.includes(members.find(({ id }) => id === memberId)?.name ?? '?'), role);
      for (const glob of globs) assert.ok(paths?.includes(glob), glob);
      assert.match(is ?? '', new RegExp(`\\b${state}\\b`, 'i'));
      assert.ok(end?.includes(expiresAt.slice(11, 16)), `${end} for ${expiresAt}`);
    }
    // Not even the owner is told that a session is private (KC-133).
    assert.doesNotMatch(shown.text, /private|src\/over/i, role);
  }
});

// Approvals.

const breaking = { actionClass: 'lease-break', leaseId: 'l_1' } as const;
function addOneOfEach(room: Team): void {
  const { ana, kim } = room;
  const raised = { actionClass: 'role-change', memberId: kim.id, role: 'operator' } as const;
  addLease(room, room.ben, 's_ben', ['l_1', 1, 'src/ben/**']);
  addApprovals(
    room,
    approval('p_delete', ana, deletion(['build/old']), OPEN),
    approval('p_quiet', ana, deletion(['build/quiet']), {
      ...OPEN,
      requestedBy: 'agent:codex:s_quiet',
    }),
    approval('p_edit', ana, edit('.github/ci.yml', '.github/cd.yml'), OPEN),
    approval('p_break', ana, breaking, OPEN),
    approval('p_role', ana, raised, OPEN),
    approval('p_done', ana, deletion(['build/done'])),
    approval('p_over', ana, deletion(['build/over']), { ...OPEN, expiresAt: at(60) }),
  );
  moveTo(room, 60);
}
/** The approvals that a page has buttons for. */
const decidable = ({ root }: Page): Id[] => {
  const actions = all(root, 'form').map(({ attrs }) => attrs['action'] ?? '');
  const ids = actions.filter((each) => each.startsWith(decisionPath('')));
  return [...new Set(ids.map((each) => each.slice(decisionPath('').length)))].sort();
};

/** Under the suggested policy. */
const MAY_DECIDE = {
  owner: ['p_break', 'p_delete', 'p_edit', 'p_quiet', 'p_role'],
  operator: ['p_break', 'p_delete', 'p_edit', 'p_quiet'],
  contributor: ['p_delete', 'p_quiet'],
  viewer: [],
};

test('approvals are what GET /v1/approvals says, with buttons for those who may decide', async (t) => {
  const { room, people } = await everyRole(t);
  assert.deepEqual(table(await page(await signedIn(room, room.owner), APPROVALS)).rows, []);
  addOneOfEach(room);
  for (const role of ROLES) {
    const query = '?state=pending';
    const { items } = await did(room, people[role], 'GET /v1/approvals', { query });
    assert.equal(items.length, 5);
    const shown = await page(await signedIn(room, people[role]), APPROVALS);
    const rows = table(shown).rows.map((cells) => cells.map(said).join(' '));
    assert.equal(rows.length, items.length, role);
    for (const row of rows) assert.match(row, /\bana\b/, role);
    for (const { subject } of items) {
      const words = 'paths' in subject ? (subject.paths ?? []) : [];
      if (subject.actionClass === 'role-change') words.push('kim', 'operator');
      assert.ok(
        rows.some((row) => words.every((word) => row.includes(word))),
        `${role}: ${words}`,
      );
    }
    assert.doesNotMatch(shown.text, /private|build\/done|build\/over/i);
    assert.deepEqual(decidable(shown), MAY_DECIDE[role], role);
    for (const id of MAY_DECIDE[role]) {
      const buttons = formsTo(shown, decisionPath(id)).flatMap((form) => all(form, 'button'));
      const names = buttons.map((button) => nameOf(shown.root, button)).sort();
      assert.equal(names.length, 2);
      assert.match(names.join('\n'), /^approve.*\ndeny/i);
    }
  }
});

test('the policy and the role of now say who gets buttons', async (t) => {
  const { room } = await everyRole(t);
  const { ben } = room;
  addOneOfEach(room);
  const web = await signedIn(room, ben);
  const form = await web.token();
  const buttons = async () => decidable(await page(web, APPROVALS));
  assert.deepEqual(await buttons(), MAY_DECIDE.contributor);
  setRule(room, 'destructive', { approvers: ['owner'] });
  assert.deepEqual(await buttons(), []);
  changeMember(room, ben, { role: 'owner' });
  assert.deepEqual(await buttons(), MAY_DECIDE.owner);
  changeMember(room, ben, { role: 'viewer' });
  assert.deepEqual(await buttons(), []);
  await changesNothing(room, async () => {
    const answer = await web.post(decisionPath('p_delete'), { form, decision: 'approved' });
    refusedPage(answer, failureIn(await settle(room, ben, 'p_delete')));
  });
});

test('approve and deny are recorded as the person, from the dashboard', async (t) => {
  const { room, people } = await everyRole(t);
  addOneOfEach(room);
  const cases: [Person, Id, RegExp, Approval['state']][] = [
    [people.contributor, 'p_delete', /^approve/i, 'approved'],
    [people.operator, 'p_edit', /^deny/i, 'denied'],
  ];
  for (const [person, id, button, state] of cases) {
    const web = await signedIn(room, person);
    const list = await page(web, APPROVALS);
    const log = await added(room, async () => {
      redirected(await web.press(list, decisionPath(id), button), APPROVALS);
    });
    assert.equal(fate(room, id)[0], state);
    const [event, ...more] = log.filter(({ kind }) => kind !== 'approval.expired');
    assert.deepEqual(more, []);
    const { kind, client, actor_id, on_behalf_of, data } = event ?? assert.fail('no event');
    const who = `human:${person.id}`;
    assert.deepEqual(
      [kind, client, actor_id, on_behalf_of],
      [...['approval.decided', 'dashboard', who, who]],
    );
    assert.deepEqual(data, { approvalId: id, state, soleHumanSelfApproval: false });
    assert.ok(!decidable(await page(web, APPROVALS)).includes(id));
  }
});

test('what the API refuses is refused with its words and status', async (t) => {
  const { room } = await everyRole(t);
  const { ana, ben, kim } = room;
  addOneOfEach(room);
  const cases: [string, Person, Id, Failure['code']][] = [
    ['decided', ben, 'p_done', 'alreadyDecided'],
    ['over', ben, 'p_over', 'alreadyDecided'],
    ['unknown', ben, 'p_none', 'notFound'],
    ['not an id', ben, 'a.b', 'invalidInput'],
    ['their own', ana, 'p_delete', 'roleDenied'],
    ['their role', ben, 'p_edit', 'roleDenied'],
    ['a viewer', kim, 'p_delete', 'roleDenied'],
  ];
  // Making a link is a write, which also ends what ran out. So everyone signs in first.
  const webs = new Map<Person, Browser>();
  for (const person of [ana, ben, kim]) webs.set(person, await signedIn(room, person));
  await changesNothing(room, async () => {
    for (const [name, person, id, code] of cases) {
      const web = webs.get(person) ?? assert.fail();
      const form = await web.token();
      for (const decision of ['approved', 'denied'] as const) {
        const failure = failureIn(await settle(room, person, id, decision));
        assert.equal(failure.code, code, name);
        refusedPage(await web.post(decisionPath(id), { form, decision }), failure, name);
      }
    }
  });
});

test('the only active person has buttons for their own request', async (t) => {
  const room = await newRoom(t);
  await invited(room, 'lee');
  addApprovals(room, approval('p_1', room.owner, deletion(), OPEN));
  const web = await signedIn(room, room.owner);
  const list = await page(web, APPROVALS);
  const log = await added(room, async () => {
    redirected(await web.press(list, decisionPath('p_1'), /^approve/i), APPROVALS);
  });
  const data = { approvalId: 'p_1', state: 'approved', soleHumanSelfApproval: true };
  assert.deepEqual(log.at(-1)?.data, data);
});

// Hostile text.

const HOSTILE = `<script>x</script>"'&amp;&lt;</td></table><b onclick="x">\u202e\u2066 z`;
/** The same length and slashes, without anything that means something in HTML. */
const harmless = (text: string) => text.replace(/[^\w/ ]/gu, 'x');

/** The elements of a page and the names of their attributes, without any text. */
const skeleton = ({ root }: Page): string[] =>
  all(root).map(({ tag, attrs }) => [tag, ...Object.keys(attrs)].join(' '));

async function seeded(t: TestContext, write: (text: string) => string) {
  const room = await newTeam(t);
  const { ana, owner } = room;
  const names = { room: `r${HOSTILE}`, member: `m${HOSTILE}`, path: `p${HOSTILE}/feat/<i>&"` };
  const [name, member, path] = [names.room, names.member, names.path].map(write) as [
    ...[string, string, string],
  ];
  room.store().write((tx) => {
    const { settings } = tx.room() ?? assert.fail();
    tx.saveSettings({ ...settings, roomName: name });
  });
  changeMember(room, ana, { name: member });
  addLease(room, ana, 's_ana', ['l_1', 1, path]);
  addApprovals(room, approval('p_1', ana, edit(path), OPEN));
  const written = { createdBy: `human:${ana.id}`, onBehalfOf: `human:${ana.id}` } as const;
  const [title, branch] = [write(`t${HOSTILE}`), write(`b${HOSTILE}`)] as [string, string];
  const text = `n\n${write(HOSTILE)}`;
  const task: Task = {
    ...{ ...written, id: 't_1', createdAt: at(0), updatedAt: at(0), state: 'open' },
    ...{ title, text, branch, assigneeId: ana.id, globs: [path] },
  };
  const handoff: Handoff = {
    ...{ ...written, id: 'h_1', createdAt: at(0), state: 'open', channel: 'shared' },
    ...{ to: { memberId: ana.id, client: null }, draftedBy: 'agent', taskId: null, commit: null },
    ...{ done: `d${text}`, remaining: `r${text}`, openQuestions: `q${text}`, branch },
    ...{ worktree: `w${branch}`, leaseIds: [], acceptedAt: null },
  };
  room.store().write((tx) => {
    tx.memory.addTask(task);
    tx.memory.addHandoff(handoff);
  });
  ok(await claim(room, ana, as('s_ana2'), ['src/a\u200b.ts']));
  const web = await signedIn(room, owner);
  const bad = await web.get(`${SIGN_IN}?code=${encodeURIComponent(write(`dash_${HOSTILE}`))}`);
  const pages = [await page(web, HOME), await page(web, APPROVALS), bad];
  for (const each of [TASKS, HANDOFFS, ACTIVITY]) pages.push(await page(web, each));
  // Someone who approves has to see that a path isn't the one it looks like.
  const visible = (value: string) => value.replace('\u202e\u2066', '\\u{202e}\\u{2066}');
  const memory = {
    task: [member, title, text, visible(path), visible(branch)],
    handoff: [
      ...[member, handoff.done, handoff.remaining, handoff.openQuestions],
      ...[visible(branch), visible(handoff.worktree ?? '')],
    ],
  };
  return { pages, name, member, path: visible(path), memory };
}

test('hostile names are text, in text and in attributes', async (t) => {
  const { pages, name, member, path, memory } = await seeded(t, (text) => text);
  const [home, approvals, , tasks, handoffs, activity] = pages;
  const holds = (at_: Page | undefined, text: string) =>
    assert.ok(textOf((at_ ?? assert.fail()).root).includes(plain(text)), text);
  for (const text of [name, member, path]) holds(home, text);
  for (const text of [member, path]) holds(approvals, text);
  for (const text of memory.task) holds(tasks, text);
  for (const text of memory.handoff) holds(handoffs, text);
  holds(activity, member);
  assert.ok(!activity?.text.includes('src/a.ts'), 'a path that isn’t this one');
  const shown = approvals ?? assert.fail();
  for (const button of formsTo(shown, decisionPath('p_1')).flatMap((form) => all(form, 'button'))) {
    const label = nameOf(shown.root, button);
    assert.ok(
      [member, path].some((text) => label.includes(plain(text))),
      label,
    );
  }
  const same = await seeded(t, harmless);
  assert.deepEqual(pages.map(skeleton), same.pages.map(skeleton), 'no element or attribute more');
});

// For everyone (D-124, 11).

function accessible({ root, text }: Page, name: string): void {
  const [html] = all(root, 'html');
  assert.match(html?.attrs['lang'] ?? '', /^en\b/, name);
  for (const tag of ['title', 'h1', 'main']) {
    const [found, ...more] = all(root, tag);
    assert.ok(found && textOf(found) !== '' && more.length === 0, `${name}: one ${tag}`);
  }
  const ids = all(root).flatMap(({ attrs }) => attrs['id'] ?? []);
  assert.equal(new Set(ids).size, ids.length, `${name}: ids are unique`);
  const [skip] = all(root, 'a', 'button');
  assert.match(skip?.attrs['href'] ?? '', /^#./, `${name}: the skip link is first`);
  assert.equal(byId(root, skip?.attrs['href']?.slice(1) ?? '').tag, 'main', name);
  for (const nav of all(root, 'nav')) {
    const { 'aria-label': label, 'aria-labelledby': by } = nav.attrs;
    assert.ok((label ?? by) && nameOf(root, nav) !== '', `${name}: navigation has a label`);
  }
  for (const found of all(root, 'table')) {
    const heads = all(found, 'th');
    assert.ok(heads.length > 0, name);
    for (const { attrs } of heads) assert.match(attrs['scope'] ?? '', /^(?:col|row)$/, name);
    for (const head of heads) assert.notEqual(nameOf(root, head), '', `${name}: an empty header`);
  }
  const names = all(root, 'button').map((button) => nameOf(root, button));
  assert.ok(!names.includes('') && new Set(names).size === names.length, `${name}: ${names}`);
  for (const { attrs } of all(root, 'input')) {
    if (attrs['type'] === 'hidden') continue;
    const labels = all(root, 'label').filter((label) => label.attrs['for'] === attrs['id']);
    assert.equal(labels.map(textOf).filter(Boolean).length, 1, `${name}: a label`);
    if (attrs['aria-describedby']) byId(root, attrs['aria-describedby']);
  }
  assert.doesNotMatch(text, /tabindex="[1-9]|autofocus/, name);
}

const PAGES = [HOME, APPROVALS, TASKS, HANDOFFS, ACTIVITY, SETTINGS];

test('every page can be used with a keyboard and a screen reader', async (t) => {
  const { room, people } = await everyRole(t);
  addOneOfEach(room);
  await did(room, room.ana, 'POST /v1/tasks', { body: { title: 'one', globs: ['src/**'] } });
  await did(room, room.ana, 'POST /v1/tasks', { body: { title: 'two' } });
  ok(await handOff(room, room.ana, room.ben));
  ok(await handOff(room, room.ben, room.ana, { branch: 'fix/a' }));
  const { code } = await link(room, room.ben);
  const out = browser(room);
  accessible(await out.get(HOME), 'signed out');
  accessible(await out.get(`${SIGN_IN}?code=${code}`), 'the link');
  accessible(await out.get(SIGN_IN), 'no code');
  accessible(await out.post(SIGN_IN, { code: 'x' }), 'a bad code');
  for (const role of ROLES) {
    const web = await signedIn(room, people[role]);
    const titles = new Set<string>();
    for (const path of PAGES) {
      const { root, ...rest } = await page(web, path);
      accessible({ root, ...rest }, `${path} as ${role}`);
      titles.add(textOf(all(root, 'title')[0] ?? assert.fail()));
      const links = all(all(root, 'nav')[0] ?? assert.fail('no navigation'), 'a');
      const current = links.filter(({ attrs }) => attrs['aria-current'] !== undefined);
      assert.deepEqual(
        current.map(({ attrs }) => [attrs['aria-current'], attrs['href']]),
        [['page', path]],
      );
      const order = links.map(({ attrs }) => attrs['href']).slice(0, PAGES.length);
      assert.deepEqual(order, PAGES);
      assert.equal(formsTo({ root, ...rest }, SIGN_OUT).length, 1);
      const styles = all(root, 'link').filter(({ attrs }) => attrs['rel'] === 'stylesheet');
      assert.deepEqual(
        styles.map(({ attrs }) => attrs['href']),
        [STYLE],
      );
    }
    assert.equal(titles.size, PAGES.length, 'each page has its own title');
    const form = await web.token();
    accessible(await web.post(decisionPath('p_none'), { form, decision: 'denied' }), 'refused');
    accessible(await web.get(`${HOME}/nothing`), 'not found');
    accessible(await web.send({ method: 'PUT', path: HOME }), 'not allowed');
  }
  const { text } = await out.get(STYLE);
  assert.match(text, /:focus(?:-visible)?[^{}]*\{[^}]*outline\s*:\s*(?!none|0)/);
  assert.doesNotMatch(text, /outline\s*:\s*(?:none|0)|url\(|@import/);
});
