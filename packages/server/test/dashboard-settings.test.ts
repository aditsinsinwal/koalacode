/** KC-139. The dashboard's settings: who sees what, and changing how long data is kept (D-127). */
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';

import { LIMITS, type Retention, type RetentionSettings, ROLES } from '@koalacode/core';

import {
  all,
  type Browser,
  browser,
  changesNothing,
  everyRole,
  fieldsOf,
  formsTo,
  type Page,
  page,
  redirected,
  refusedPage,
  SETTINGS,
  signedIn,
  signedOut,
  textOf,
} from './dashboard-helpers.ts';
import { did, type Team } from './decide-helpers.ts';
import { events } from './http-helpers.ts';

const FOREVER: Retention = { keep: 'until-deleted' };
const days = (count: number): Retention => ({ keep: 'days', days: count });

const kept = async (room: Team): Promise<RetentionSettings> =>
  (await did(room, room.owner, 'GET /v1/settings')).retention;

async function withOwner(t: TestContext, retention: RetentionSettings) {
  const { room, people } = await everyRole(t);
  await did(room, room.owner, 'PATCH /v1/settings', { body: { retention } });
  return { room, people, web: await signedIn(room, room.owner) };
}

/** The form as the browser has it. */
const formOn = (shown: Page) => fieldsOf(formsTo(shown, SETTINGS)[0]);
const save = async (web: Browser, over: Record<string, string>): Promise<Page> =>
  web.post(SETTINGS, { ...formOn(await page(web, SETTINGS)), ...over });

test('someone who is not signed in sees no settings and changes none', async (t) => {
  const { room, web } = await withOwner(t, { events: days(90), content: FOREVER });
  const form = formOn(await page(web, SETTINGS));
  await changesNothing(room, async () => {
    signedOut(await browser(room).get(SETTINGS));
    signedOut(await browser(room).post(SETTINGS, { ...form, events: 'until-deleted' }));
  });
});

test('everyone sees how long data is kept, and only the owner the rest and the form', async (t) => {
  const { room, people } = await withOwner(t, { events: days(1), content: FOREVER });
  const body = { protectedPaths: ['secret-plans/**'], briefTokenBudget: 1234 };
  await did(room, room.owner, 'PATCH /v1/settings', { body });
  for (const role of ROLES) {
    const shown = await page(await signedIn(room, people[role]), SETTINGS);
    const text = textOf(shown.root);
    const isOwner = role === 'owner';
    assert.equal(formsTo(shown, SETTINGS).length, isOwner ? 1 : 0, role);
    for (const each of ['secret-plans/**', '1234', 'Changing protected files']) {
      assert.equal(text.includes(each), isOwner, `${role}: ${each}`);
    }
    if (isOwner) continue;
    assert.deepEqual(
      all(shown.root, 'dd').map(textOf),
      ['1 day', 'Until the owner deletes it'],
      role,
    );
  }
});

test('the form starts with what is set, and saving it as it is changes nothing', async (t) => {
  const { room, web } = await withOwner(t, { events: days(45), content: FOREVER });
  const { form, ...rest } = formOn(await page(web, SETTINGS));
  assert.ok(form);
  assert.deepEqual(rest, {
    ...{ events: 'days', 'events-days': '45', content: 'until-deleted', 'content-days': '' },
    confirmed: 'no',
  });
  await changesNothing(room, async () => redirected(await save(web, {}), SETTINGS));
});

test('keeping data for as long or longer is saved at once', async (t) => {
  const { room, web } = await withOwner(t, { events: days(30), content: days(30) });
  redirected(await save(web, { 'events-days': '31' }), SETTINGS);
  assert.deepEqual(await kept(room), { events: days(31), content: days(30) });
  const event = events(room).at(-1);
  assert.deepEqual([event?.kind, event?.data], ['settings.changed', { changed: ['retention'] }]);
  // The number that is still in the field doesn't count.
  redirected(await save(web, { content: 'until-deleted' }), SETTINGS);
  assert.deepEqual(await kept(room), { events: days(31), content: FOREVER });
});

test('keeping data for less time asks first, and then does what it said', async (t) => {
  const start = { events: days(90), content: FOREVER };
  const { room, web } = await withOwner(t, start);
  const cases: [Record<string, string>, RetentionSettings, string[]][] = [
    [{ 'events-days': '89' }, { ...start, events: days(89) }, ['89 days']],
    [{ content: 'days', 'content-days': '3650' }, { ...start, content: days(3650) }, ['3650 days']],
    // One is longer, the other shorter.
    [
      { events: 'until-deleted', content: 'days', 'content-days': '7' },
      { events: FOREVER, content: days(7) },
      ['7 days'],
    ],
  ];
  for (const [over, next, words] of cases) {
    await did(room, room.owner, 'PATCH /v1/settings', { body: { retention: start } });
    let asked: Page | undefined;
    await changesNothing(room, async () => {
      for (const confirmed of ['no', '', 'Yes']) {
        asked = await save(web, { ...over, confirmed });
        assert.equal(asked.status, 200);
      }
    });
    assert.ok(asked);
    const text = textOf(asked.root);
    for (const each of ['Nothing has changed yet', '90 days', ...words]) {
      assert.ok(text.includes(each), each);
    }
    redirected(await web.press(asked, SETTINGS, /less time/), SETTINGS);
    assert.deepEqual(await kept(room), next);
  }
});

test('only the owner can change it, also with a form made by hand', async (t) => {
  const { room, people, web } = await withOwner(t, { events: days(90), content: FOREVER });
  const own = formOn(await page(web, SETTINGS));
  await changesNothing(room, async () => {
    for (const role of ROLES.filter((each) => each !== 'owner')) {
      const other = await signedIn(room, people[role]);
      const form = await other.token();
      for (const confirmed of ['no', 'yes']) {
        const sent = { ...own, form, 'events-days': '1', confirmed };
        assert.equal((await other.post(SETTINGS, sent)).status, 403, role);
      }
    }
  });
});

test('a form of another session, or from elsewhere, changes nothing', async (t) => {
  const { room, web } = await withOwner(t, { events: days(90), content: FOREVER });
  const good = { ...formOn(await page(web, SETTINGS)), events: 'until-deleted' };
  const form = await (await signedIn(room, room.owner)).token();
  await changesNothing(room, async () => {
    assert.equal((await web.post(SETTINGS, { ...good, form })).status, 403);
    const Origin = 'http://evil.example';
    assert.equal((await web.post(SETTINGS, good, { Origin })).status, 403);
    for (const name of Object.keys(good)) {
      const rest = Object.fromEntries(Object.entries(good).filter(([each]) => each !== name));
      assert.equal((await web.post(SETTINGS, rest)).status, 400, name);
    }
    assert.equal((await web.post(SETTINGS, { ...good, failMode: 'open' })).status, 400);
  });
  redirected(await web.post(SETTINGS, good), SETTINGS);
});

test('a number the API does not allow is refused with its words, and never asked about', async (t) => {
  const { room, web } = await withOwner(t, { events: days(90), content: FOREVER });
  const most = LIMITS.retentionDays.max;
  const field = 'retention.events.days';
  await changesNothing(room, async () => {
    for (const confirmed of ['no', 'yes']) {
      for (const sent of ['0', `${most + 1}`]) {
        const params = { field, problem: 'not-allowed' } as const;
        const answer = await save(web, { 'events-days': sent, confirmed });
        refusedPage(answer, { code: 'invalidInput', params } as never, sent);
      }
      for (const sent of ['', ' 7', '-1', '7.5', '1e2', '0x10', '٧', 'seven']) {
        const params = { field, problem: 'wrong-type' } as const;
        const answer = await save(web, { 'events-days': sent, confirmed });
        refusedPage(answer, { code: 'invalidInput', params } as never, sent);
      }
      for (const events of ['', 'Days', 'forever', '__proto__']) {
        assert.equal((await save(web, { events, confirmed })).status, 400, events);
      }
    }
  });
});

test('one wrong value is refused at once, also when the other is a shorter time', async (t) => {
  const { room, web } = await withOwner(t, { events: days(90), content: days(90) });
  const wrong = [
    { keep: 'days', count: '' },
    { keep: 'days', count: '7\u200b' },
    { keep: 'days', count: '0' },
    { keep: 'days', count: `${LIMITS.retentionDays.max + 1}` },
    { keep: 'forever', count: '7' },
  ];
  await changesNothing(room, async () => {
    for (const { keep, count } of wrong) {
      for (const [bad, good] of [
        ['events', 'content'],
        ['content', 'events'],
      ] as const) {
        const sent = { [bad]: keep, [`${bad}-days`]: count, [good]: 'days', [`${good}-days`]: '7' };
        const answer = await save(web, sent);
        assert.equal(answer.status, 400, `${bad}: ${keep} ${count}`);
        assert.equal(formsTo(answer, SETTINGS).length, 0, 'it does not ask');
      }
    }
  });
});

test('the page and the question say what gets deleted, and the question that it is for good', async (t) => {
  const { room, people, web } = await withOwner(t, { events: days(90), content: FOREVER });
  const pages = [
    await page(web, SETTINGS),
    await page(await signedIn(room, people.viewer), SETTINGS),
    await save(web, { 'events-days': '7' }),
  ];
  for (const { root } of pages) {
    assert.match(textOf(root), /deletes what is older .* open tasks and open handoffs included/);
    assert.doesNotMatch(textOf(root), /yet\. It keeps|doesn't delete/);
  }
  const { root } = pages.at(-1) ?? assert.fail();
  assert.match(textOf(root), /Nobody can bring it back, except from a backup/);
});
