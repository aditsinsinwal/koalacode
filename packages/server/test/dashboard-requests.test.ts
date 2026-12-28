/** KC-130. KC-137. What the dashboard refuses: forms from elsewhere, bad bodies, paths, methods and too many requests. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { Failure } from '@koalacode/core';

import {
  ACTIVITY,
  APPROVALS,
  browser,
  changesNothing,
  decisionPath,
  HANDOFFS,
  HOME,
  link,
  redirected,
  refusedPage,
  SETTINGS,
  SIGN_IN,
  SIGN_OUT,
  STYLE,
  signedIn,
  signedOut,
  TASKS,
} from './dashboard-helpers.ts';
import { addApprovals, approval, deletion, fate, newTeam, type Team } from './decide-helpers.ts';
import {
  CLOCK_ERROR,
  FROM,
  newRoom,
  noEndpoint,
  probe,
  type Running,
  raw,
  refused,
  secret,
  slowDown,
  until,
} from './http-helpers.ts';

const P_1 = decisionPath('p_1');
const askedByAna = (room: Team) =>
  addApprovals(room, approval('p_1', room.ana, deletion(['build']), { state: 'pending' }));

/** ben, who may decide `p_1`, and one good request for each form. */
async function withForms(t: Parameters<typeof newTeam>[0]) {
  const room = await newTeam(t);
  askedByAna(room);
  const web = await signedIn(room, room.ben);
  const form = await web.token();
  const { code } = await link(room, room.ben);
  const forms: [string, Record<string, string>][] = [
    [P_1, { form, decision: 'approved' }],
    [SIGN_OUT, { form }],
    [SIGN_IN, { code }],
  ];
  /** The session, the approval and the link are as they were, and each request works. */
  const allWork = async () => {
    assert.equal((await web.get(HOME)).status, 200, 'still signed in');
    assert.deepEqual(fate(room, 'p_1'), ['pending', null]);
    await browser(room).signIn(code);
    redirected(await web.post(P_1, { form, decision: 'approved' }), APPROVALS);
    redirected(await web.post(SIGN_OUT, { form }), HOME);
  };
  return { room, web, form, code, forms, allWork };
}

const isRefusal = (status: number) => status >= 400 && status < 500;

test('a form that was not sent by a page of this server changes nothing', async (t) => {
  const { room, web, forms, allWork } = await withForms(t);
  const { port } = room;
  const origins = [undefined, '', 'null', 'http://evil.example', `http://evil.example:${port}`];
  origins.push('http://127.0.0.1', `http://127.0.0.1:${port}0`, `http://localhost:${port}`);
  origins.push(`https://127.0.0.1:${port}`, `http://127.0.0.1:${port}/`);
  const types = [
    undefined,
    '',
    'text/plain',
    'application/json',
    'multipart/form-data; boundary=a',
  ];
  const evil = `evil.example:${port}`;
  const wrong = [
    ...origins.map((Origin) => ({ Origin })),
    ...types.map((type) => ({ 'Content-Type': type })),
    { Host: evil, Origin: `http://${evil}` },
  ];
  await changesNothing(room, async () => {
    for (const [path, fields] of forms) {
      for (const headers of wrong) {
        const from = path === SIGN_IN ? browser(room) : web;
        const { status, cookies } = await from.post(path, fields, headers);
        const hint = `${path} ${JSON.stringify(headers)}: ${status}`;
        assert.ok(isRefusal(status), hint);
        assert.deepEqual(cookies, [], hint);
      }
    }
  });
  await allWork();
});

test('a form without the token of its own session changes nothing', async (t) => {
  const { room, web, form, allWork } = await withForms(t);
  const same = await signedIn(room, room.ben);
  const other = await signedIn(room, room.owner);
  const wrong = [undefined, '', 'x', `${form}x`, form.slice(0, -1), await same.token()];
  wrong.push(await other.token(), web.cookie, room.ben.token);
  assert.ok(new Set(wrong).size === wrong.length && !wrong.includes(form));
  await changesNothing(room, async () => {
    for (const each of wrong) {
      const own: Record<string, string> = each === undefined ? {} : { form: each };
      for (const [path, fields] of [
        [P_1, { ...own, decision: 'approved' }],
        [SIGN_OUT, own],
      ] as const) {
        const { status, cookies } = await web.post(path, fields);
        assert.ok(isRefusal(status), `${path} ${each}: ${status}`);
        assert.deepEqual(cookies, [], path);
      }
    }
    signedOut(await browser(room).post(P_1, { form, decision: 'approved' }), 'no cookie');
  });
  await allWork();
});

test('a page is only for the names of this server', async (t) => {
  const room = await newRoom(t);
  const web = await signedIn(room, room.owner);
  const { status, text } = await web.get(HOME, { Host: `evil.example:${room.port}` });
  assert.ok(isRefusal(status));
  assert.doesNotMatch(text, /Billabong|sam/);
});

test('a body has exactly its fields, each once, in at most 4 KB', async (t) => {
  const { room, web, forms, allWork } = await withForms(t);
  const large = `x=${'a'.repeat(4096)}`;
  await changesNothing(room, async () => {
    for (const [path, fields] of forms) {
      const good = `${new URLSearchParams(fields)}`;
      const cases: [string, string, number, Record<string, string>?][] = [
        ['too large', `${good}&${large}`, 413],
        ['too large, in chunks', `${good}&${large}`, 413, { 'Transfer-Encoding': 'chunked' }],
        ['an unknown field', `${good}&x=1`, 400],
        ['__proto__', `${good}&__proto__=1`, 400],
        ['each twice', `${good}&${good}`, 400],
        ['nothing', '', 400],
        ['another name', good.replace('=', 'x='), 400],
        ['half an escape', `${good}%z`, 400],
        ['not UTF-8', `${good}%ff`, 400],
      ];
      for (const [name, body, expected, headers] of cases) {
        const { status, cookies } = await web.post(path, body, headers);
        assert.deepEqual([status, cookies], [expected, []], `${path}: ${name}`);
      }
    }
    const [, decide = {}] = forms[0] ?? [];
    for (const decision of ['', 'Approved', 'pending', 'toString']) {
      assert.equal((await web.post(P_1, { ...decide, decision })).status, 400, decision);
    }
    const exact = (bytes: number) => browser(room).post(SIGN_IN, `code=${'a'.repeat(bytes - 5)}`);
    assert.deepEqual([(await exact(4096)).status, (await exact(4097)).status], [401, 413]);
  });
  await allWork();
});

const METHODS: [string, string[]][] = [
  [HOME, ['GET']],
  [APPROVALS, ['GET']],
  [TASKS, ['GET']],
  [HANDOFFS, ['GET']],
  [ACTIVITY, ['GET']],
  [SETTINGS, ['GET', 'POST']],
  [STYLE, ['GET']],
  [SIGN_IN, ['GET', 'POST']],
  [SIGN_OUT, ['POST']],
  [P_1, ['POST']],
];
const UNKNOWN = [
  '/',
  '/nothing',
  '/approvals/',
  '/approvals/p_1/more',
  '/tasks/t_1',
  '/handoffs/',
  '/style.css/',
  '/__proto__',
];
UNKNOWN.push('/%61pprovals', '//evil.example', '/../v1/status');

test('other paths are not found, and other methods are not allowed', async (t) => {
  const { room, web, allWork } = await withForms(t);
  for (const from of [web, browser(room)]) {
    for (const [path, allowed] of METHODS) {
      const { origin: Origin } = from.site;
      for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
        if (allowed.includes(method)) continue;
        const page = await from.send({ method, path, headers: { Origin } });
        assert.equal(page.status, 405, `${method} ${path}`);
        const allow = page.headers['allow']?.split(/, ?/).sort();
        assert.deepEqual(allow, allowed, `${method} ${path}`);
        if (method === 'HEAD') assert.equal(page.text, '');
      }
    }
    for (const path of UNKNOWN) assert.equal((await from.get(HOME + path)).status, 404, path);
    assert.equal((await from.send({ method: 'HEAD', path: `${HOME}/nothing` })).status, 404);
  }
  refused(await raw(room, { method: 'GET', path: '/dashboardx' }), noEndpoint);
  await allWork();
});

/** Stops the ticks, once every count has recovered. */
function freeze(room: Running): void {
  room.ticks.now += 3_600_000;
  room.ticks.frozen = true;
}

// The browser of these tests checks the headers of each answer.
test('every kind of answer has the headers of D-124', async (t) => {
  const { room, web, form } = await withForms(t);
  const viewer = await signedIn(room, room.kim);
  const own = await viewer.token();
  const decision = 'denied';
  const pages = [
    await browser(room).get(HOME),
    await web.get(HOME),
    await browser(room).get(STYLE),
    await web.get(`${HOME}/nothing`),
    await web.send({ method: 'PUT', path: HOME }),
    await web.post(SIGN_IN, ''),
    await web.post(SIGN_IN, `code=${'a'.repeat(5000)}`),
    await viewer.post(P_1, { form: own, decision }),
    await web.post(P_1, { form, decision }),
    await web.post(P_1, { form, decision }),
  ];
  room.clock.broken = true;
  const broken = await web.get(HOME);
  assert.doesNotMatch(broken.text, new RegExp(`${CLOCK_ERROR}|sqlite|stack|\\.ts`, 'i'));
  room.clock.broken = false;
  freeze(room);
  for (let sent = 0; sent < 100; sent += 1) await probe(room, room.ben.token);
  pages.push(broken, await web.get(HOME));
  const expected = [401, 200, 200, 404, 405, 400, 413, 403, 303, 409, 503, 429];
  assert.deepEqual(
    pages.map(({ status }) => status),
    expected,
  );
});

// Counts.

const address = (value: string) => ({ [FROM]: value });

test('failed sign-ins count for the address, together with the API', async (t) => {
  const room = await newRoom(t);
  const { code } = await link(room, room.owner);
  freeze(room);
  for (let sent = 0; sent < 20; sent += 1) {
    assert.equal((await browser(room).post(SIGN_IN, { code: secret('dash') })).status, 401);
  }
  const web = browser(room);
  const limited = await web.post(SIGN_IN, { code });
  refusedPage(limited, slowDown(3), 'also with a good code');
  assert.equal(limited.headers['retry-after'], '3');
  refused(await raw(room, { method: 'GET', path: '/v1/goal' }), slowDown(3));
  const elsewhere = await web.post(SIGN_IN, { code: secret('dash') }, address('192.0.2.1'));
  assert.equal(elsewhere.status, 401);
  room.ticks.now += 3000;
  await web.signIn(code);
});

test('pages count for the token, together with the API', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const [web, other] = [await signedIn(room, ana), await signedIn(room, ben)];
  freeze(room);
  for (let sent = 0; sent < 100; sent += 1) await probe(room, ana.token);
  const limited = await web.get(HOME);
  const failure: Failure = slowDown(1);
  refusedPage(limited, failure);
  assert.equal(limited.headers['retry-after'], '1');
  refusedPage(await web.get(APPROVALS, address('192.0.2.1')), failure);
  assert.equal((await other.get(HOME)).status, 200, 'someone else');
  room.ticks.now += 3_600_000;
  let shown = 0;
  while (shown <= 100 && (await web.get(HOME)).status === 200) shown += 1;
  assert.ok(shown > 0 && shown <= 100, `${shown} pages at once`);
  refused(await probe(room, ana.token), failure);
});

// Secrets.

test('each request is logged, and no secret is in the log, the file or a later page', async (t) => {
  const { room, web, form, code } = await withForms(t);
  const quiet = () => until(() => room.log.length >= room.answers.length + web.pages.length, 'log');
  await quiet();
  const from = room.log.length;
  const first = web.pages.length;
  const { cookie: old = '' } = web;
  await web.get(`${SIGN_IN}?code=${code}`);
  const later = web.pages.length;
  await web.signIn(code);
  const { cookie = '' } = web;
  await web.get(HOME);
  await web.get(APPROVALS);
  await web.get(STYLE);
  await web.get(`${HOME}/nothing?code=${code}`);
  await web.send({ method: 'PUT', path: `${SIGN_IN}?code=${code}` });
  await web.post(SIGN_IN, { code });
  await web.post(P_1, { form: await web.token(), decision: 'approved' });
  const sent = web.pages.slice(first);
  await until(() => room.log.length >= from + sent.length, 'an entry for each request');
  const entries = room.log.slice(from);
  assert.deepEqual(
    entries.map(({ status }) => status),
    sent.map(({ status }) => status),
  );
  const methods = ['GET', 'POST', 'GET', 'GET', 'GET', 'GET', 'PUT', 'POST', 'GET', 'POST'];
  assert.deepEqual(
    entries.map(({ method }) => method),
    methods,
  );

  const forms = [form, await web.token()];
  const written = [JSON.stringify(room.log)];
  for (const file of [room.file, `${room.file}-wal`]) {
    if (existsSync(file)) written.push(readFileSync(file, 'latin1'));
  }
  for (const text of written) {
    for (const each of [code.slice(5), cookie, old, ...forms]) assert.ok(!text.includes(each));
  }
  for (const { text, headers } of web.pages.slice(later)) {
    const shown = text + JSON.stringify(headers);
    for (const each of [code.slice(5), cookie, old]) assert.ok(!shown.includes(each), text);
  }
});
