/** KC-130. The dashboard's links and sessions: who gets one, how long it lasts, and what ends it (D-124). */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  APPROVALS,
  all,
  Browser,
  browser,
  changeMember,
  changesNothing,
  formsTo,
  HOME,
  link,
  moveToMs,
  type Page,
  redirected,
  SIGN_IN,
  SIGN_OUT,
  signedIn,
  signedOut,
} from './dashboard-helpers.ts';
import { as, newTeam } from './decide-helpers.ts';
import { at } from './helpers.ts';
import {
  badToken,
  call,
  folderFor,
  HOUR,
  invalid,
  invite,
  join_,
  joined,
  newRoom,
  ok,
  type Person,
  type Room,
  raw,
  refused,
  revoke,
  secret,
  works,
} from './http-helpers.ts';
import { certificate, fakeNetwork, PRIVATE } from './start-helpers.ts';

const MINUTES_5 = 5 * 60_000;
const HOURS_12 = 12 * HOUR * 1000;

/** What a browser without a session gets for this code. */
const tried = (room: Room, code: string): Promise<Page> => browser(room).post(SIGN_IN, { code });
const statusOf = async (web: Browser) => (await web.get(HOME)).status;

// Links.

test('every role gets a link for five minutes, but no agent does', async (t) => {
  const room = await newTeam(t);
  const codes = new Set<string>();
  await changesNothing(room, async () => {
    for (const person of [room.owner, room.ana, room.kim, room.kim]) {
      const { code, expiresAt, ...rest } = await link(room, person);
      assert.match(code, /^dash_[\w-]{32,}$/);
      assert.deepEqual([expiresAt, rest], [at(300), {}]);
      codes.add(code);
    }
    const { token } = room.ana;
    const endpoint = 'POST /v1/dashboard/links';
    const agent = await call(room, endpoint, { token, headers: as('s_ana'), body: {} });
    refused(agent, { code: 'roleDenied', params: { reason: 'person-only' } });
    const body = { role: 'owner' } as never;
    refused(await call(room, endpoint, { token, body }), invalid('role', 'unknown-field'));
  });
  assert.equal(codes.size, 4);
});

test('opening a link shows a button, and only the button uses it up', async (t) => {
  const room = await newRoom(t);
  const { code } = await link(room, room.owner);
  const web = browser(room);
  const path = `${SIGN_IN}?code=${code}`;
  let page = await web.get(path);
  for (let times = 0; times < 3; times += 1) page = await web.get(path);
  assert.deepEqual([page.status, web.cookie], [200, undefined]);
  assert.equal(all(formsTo(page, SIGN_IN)[0] ?? assert.fail(page.text), 'button').length, 1);
  redirected(await web.press(page, SIGN_IN, /sign in/i), HOME);
  assert.equal(await statusOf(web), 200);
  assert.equal((await tried(room, code)).status, 401, 'a second time');
  assert.equal(await statusOf(web), 200, 'the session goes on');
});

test('a link ends five minutes after it was made', async (t) => {
  const room = await newRoom(t);
  const [first, second] = [await link(room, room.owner), await link(room, room.owner)];
  moveToMs(room, MINUTES_5 - 1);
  await browser(room).signIn(first.code);
  moveToMs(room, MINUTES_5);
  assert.equal((await tried(room, second.code)).status, 401);
});

test('every code that does not work gets the same answer', async (t) => {
  const room = await newRoom(t);
  const { owner } = room;
  const ana = await joined(room, 'ana');
  const expired = await link(room, owner);
  moveToMs(room, MINUTES_5);
  const [used, revoked] = [await link(room, owner), await link(room, ana)];
  await browser(room).signIn(used.code);
  ok(await revoke(room, ana.id));
  const expected = await tried(room, secret('dash'));
  assert.deepEqual([expected.status, expected.cookies], [401, []]);
  const codes = [used.code, expired.code, revoked.code, 'x', 'dash_', `${used.code}x`];
  codes.push(owner.token, 'dash_é', '__proto__', `dash_${'a'.repeat(300)}`, 'a b\n<b>"');
  for (const code of codes) {
    const { status, cookies, text } = await tried(room, code);
    assert.deepEqual([status, cookies, text], [401, [], expected.text], code);
  }
});

test('two who use a link at once get one session', async (t) => {
  const room = await newRoom(t);
  const { code } = await link(room, room.owner);
  const hold = new Promise<void>((done) => {
    setTimeout(done, 50);
  });
  const webs = [browser(room), browser(room)];
  const pages = await Promise.all(webs.map((web) => web.post(SIGN_IN, { code }, {}, hold)));
  assert.deepEqual(pages.map(({ status }) => status).sort(), [303, 401]);
  assert.equal(webs.filter(({ cookie }) => cookie !== undefined).length, 1);
});

test('a token has at most five links and five sessions, and the oldest ends first', async (t) => {
  const room = await newRoom(t);
  const { owner } = room;
  const ana = await joined(room, 'ana');
  // Another token of the same member counts apart.
  const second = ok(await join_(room, await invite(room, ana.id))).token;
  const others = [await link(room, owner), await link(room, { ...ana, token: second })];
  const codes: string[] = [];
  for (let made = 0; made < 6; made += 1) codes.push((await link(room, ana)).code);
  assert.equal((await tried(room, codes[0] ?? '')).status, 401, 'the oldest link');
  const webs: Browser[] = [];
  for (const code of [...others.map((other) => other.code), ...codes.slice(1)]) {
    const web = browser(room);
    await web.signIn(code);
    webs.push(web);
  }
  for (const web of webs) assert.equal(await statusOf(web), 200);
  webs.push(await signedIn(room, ana));
  const now = await Promise.all(webs.map(statusOf));
  assert.deepEqual(now, [200, 200, 401, 200, 200, 200, 200, 200]);
});

test('a restart ends links and sessions', async (t) => {
  const room = await newRoom(t);
  const web = await signedIn(room, room.owner);
  const { code } = await link(room, room.owner);
  await room.restart();
  assert.equal((await tried(room, code)).status, 401);
  const after = browser(room);
  after.cookie = web.cookie;
  signedOut(await after.get(HOME));
  await works(room, room.owner.token);
});

// Sessions.

/** The attributes of the only cookie, without its value. */
function attributes({ cookies }: Page): { value: string; rest: string[] } {
  assert.equal(cookies.length, 1);
  const [pair = '', ...rest] = (cookies[0] ?? '').split('; ');
  assert.match(pair, /^koala_dashboard=/);
  return { value: pair.slice('koala_dashboard='.length), rest: rest.sort() };
}
const COOKIE = ['HttpOnly', 'Path=/dashboard', 'SameSite=Strict'];

test('the cookie has exactly the attributes of D-124', async (t) => {
  const room = await newRoom(t);
  const { code } = await link(room, room.owner);
  const { value, rest } = attributes(await tried(room, code));
  assert.match(value, /^[\w-]{32,}$/);
  assert.deepEqual(rest, COOKIE);
  assert.ok(!code.includes(value) && !room.owner.token.includes(value));
});

test('over HTTPS the cookie is Secure too', async (t) => {
  const doors = await fakeNetwork(t);
  const names = ['den.example'];
  const { cert, key } = certificate(folderFor(t), 'den', names);
  const over = { host: PRIVATE, allowedHosts: names, tls: { cert, key } };
  const room = await newRoom(t, over);
  const door = doors.find(({ host }) => host === PRIVATE) ?? assert.fail('no HTTPS');
  const away = { port: door.reach(), ca: cert };
  const web = new Browser({ ...away, origin: `https://den.example:${door.port}` });
  const { code } = await link(room, room.owner);
  const plainOrigin = { Origin: `http://den.example:${door.port}` };
  assert.notEqual((await web.post(SIGN_IN, { code }, plainOrigin)).status, 303);
  const page = await web.post(SIGN_IN, { code });
  assert.deepEqual(attributes(page).rest, [...COOKIE, 'Secure'].sort());
  assert.equal(await statusOf(web), 200);
  const here = await tried(room, (await link(room, room.owner)).code);
  assert.deepEqual(attributes(here).rest, COOKIE, 'plain HTTP on this computer');
});

test('a session ends after twelve hours, also when it is used', async (t) => {
  const room = await newRoom(t);
  const web = await signedIn(room, room.owner);
  moveToMs(room, HOURS_12 - 1);
  assert.equal(await statusOf(web), 200);
  moveToMs(room, HOURS_12);
  signedOut(await web.get(HOME));
});

test('signing out ends this session only and clears the cookie', async (t) => {
  const room = await newRoom(t);
  const [web, other] = [await signedIn(room, room.owner), await signedIn(room, room.owner)];
  const { cookie } = web;
  const page = await web.press(await web.get(HOME), SIGN_OUT, /sign out/i);
  redirected(page, HOME);
  const { value, rest } = attributes(page);
  assert.equal(value, '');
  assert.ok(rest.some((each) => /^(?:Max-Age=0|Expires=Thu, 01 Jan 1970 .*)$/i.test(each)));
  assert.ok(rest.includes('Path=/dashboard'));
  web.cookie = cookie;
  signedOut(await web.get(HOME), 'the old cookie');
  assert.equal(await statusOf(other), 200);
  redirected(await browser(room).post(SIGN_OUT, { form: 'x' }), HOME);
});

const ENDS: [string, (room: Room, person: Person) => unknown][] = [
  ['revoking the token', async (room, { id }) => ok(await revoke(room, id))],
  ['forgetting the member', (room, person) => changeMember(room, person, { state: 'forgotten' })],
];
for (const [name, end] of ENDS) {
  test(`${name} ends the session at once`, async (t) => {
    const room = await newRoom(t);
    const ana = await joined(room, 'ana');
    const web = await signedIn(room, ana);
    const form = await web.token();
    await end(room, ana);
    for (const path of [HOME, APPROVALS]) signedOut(await web.get(path), path);
    signedOut(await web.post(`${APPROVALS}/p_1`, { form, decision: 'approved' }));
  });
}

test('a cookie that is not whole is signed out and never an error', async (t) => {
  const room = await newRoom(t);
  const web = await signedIn(room, room.owner);
  const elsewhere = await newRoom(t);
  const other = await signedIn(elsewhere, elsewhere.owner);
  const value = web.cookie ?? '';
  const good = `koala_dashboard=${value}`;
  const foreign = `koala_dashboard=${other.cookie}`;
  const bad = [
    foreign,
    `${good}x`,
    good.slice(0, -1),
    `koala_dashboard="${value}"`,
    'koala_dashboard',
  ];
  bad.push('koala_dashboard=', 'koala_dashboard=%zz', 'koala_dashboard=__proto__', ';;=;', '=');
  bad.push(`${good}; ${good}`, `${good}; koala_dashboard=x`, `koala_dashboard=x; ${good}`);
  bad.push(`x${good}`, `Koala_Dashboard=${value}`, `koala_dashboard=${'a'.repeat(4000)}`);
  for (const Cookie of bad) signedOut(await web.get(HOME, { Cookie }), Cookie);
  // Other programs on this computer have cookies too.
  for (const Cookie of [`a=1; ${good}`, `${good}; xkoala_dashboard=1`]) {
    assert.equal((await web.get(HOME, { Cookie })).status, 200, Cookie);
  }
});

test('signing in always gives a new secret, whatever cookie was there', async (t) => {
  const room = await newRoom(t);
  const web = browser(room);
  const planted = 'planted-by-someone-else-0123456789abcdefghij';
  const [cookies, forms] = [[planted], [] as string[]];
  web.cookie = planted;
  for (let times = 0; times < 2; times += 1) {
    await web.signIn((await link(room, room.owner)).code);
    cookies.push(web.cookie ?? '');
    forms.push(await web.token());
  }
  assert.deepEqual([new Set(cookies).size, new Set(forms).size], [3, 2]);
  signedOut(await web.get(HOME, { Cookie: `koala_dashboard=${planted}` }));
});

test('a room token is no session, and a session is no room token', async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  const Authorization = `Bearer ${token}`;
  signedOut(await browser(room).get(HOME, { Authorization }));
  signedOut(await browser(room).get(HOME, { Cookie: `koala_dashboard=${token}` }));
  const { cookie = '' } = await signedIn(room, room.owner);
  const options = { method: 'GET', path: '/v1/status' };
  const Cookie = `koala_dashboard=${cookie}`;
  refused(await raw(room, { ...options, headers: { Cookie } }), badToken('missing'));
  assert.equal((await raw(room, { ...options, token: cookie })).status, 401);
});
