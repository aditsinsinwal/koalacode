/** KC-111. Request limits: per token, per address, and the memory they take (D-111). */
import assert from 'node:assert/strict';
import { Agent, request } from 'node:http';
import { test } from 'node:test';

import { SETTINGS } from './helpers.ts';
import {
  type Answer,
  badToken,
  call,
  FROM,
  invalid,
  invite,
  join_,
  joined,
  NOT_JSON,
  newRoom,
  newServer,
  notYet,
  ok,
  probe,
  type Running,
  raw,
  refused,
  secret,
  slowDown,
} from './http-helpers.ts';

/** Sends the same request until it is limited. Returns how many got through. */
async function burst(send: () => Promise<Answer>, most: number): Promise<number> {
  for (let sent = 0; sent <= most; sent += 1) {
    if ((await send()).status === 429) return sent;
  }
  assert.fail(`more than ${most} got through`);
}

/** Stops the ticks, once every count has recovered. */
function freeze(room: Running): void {
  room.ticks.now += 3_600_000;
  room.ticks.frozen = true;
}

const anonymous = (room: Running, from?: string) =>
  call(room, 'GET /v1/goal', { headers: { [FROM]: from } });

test('a token may send 100 at once and 20 a second after that', async (t) => {
  const room = await newRoom(t);
  const send = () => probe(room, room.owner.token);
  freeze(room);
  assert.equal(await burst(send, 101), 100);
  refused(await send(), slowDown(1));

  room.ticks.now += 49;
  refused(await send(), slowDown(1));
  // What was refused did not count.
  room.ticks.now += 1;
  refused(await send(), notYet);
  refused(await send(), slowDown(1));
  room.ticks.now += 1000;
  assert.equal(await burst(send, 21), 20);
  // Waiting longer never gives more than 100.
  room.ticks.now += 3_600_000;
  assert.equal(await burst(send, 101), 100);
});

test('requests at the same moment are all counted', async (t) => {
  const room = await newRoom(t);
  freeze(room);
  const answers = await Promise.all(
    Array.from({ length: 110 }, () => probe(room, room.owner.token)),
  );
  assert.equal(answers.filter(({ status }) => status === 429).length, 10);
});

test('each token has its own count, also for one member', async (t) => {
  const room = await newRoom(t);
  const ana = await joined(room, 'ana');
  const second = ok(await join_(room, await invite(room, ana.id))).token;
  freeze(room);
  await burst(() => probe(room, ana.token), 101);
  refused(await probe(room, second), notYet);
  refused(await probe(room, room.owner.token), notYet);
  // The address does not matter for a token.
  refused(await probe(room, ana.token, { [FROM]: '192.0.2.1' }), slowDown(1));
});

test('a token that is limited takes nothing from its address', async (t) => {
  const room = await newRoom(t);
  freeze(room);
  const send = () => probe(room, room.owner.token);
  await burst(send, 101);
  for (let sent = 0; sent < 25; sent += 1) refused(await send(), slowDown(1));
  assert.equal(await burst(() => anonymous(room), 21), 20);
});

test('without a valid token, an address may send 20 at once and one every 3 seconds', async (t) => {
  const room = await newRoom(t);
  const send = () => anonymous(room);
  freeze(room);
  assert.equal(await burst(send, 21), 20);
  refused(await send(), slowDown(3));
  room.ticks.now += 1000;
  refused(await send(), slowDown(2));
  room.ticks.now += 1999;
  refused(await send(), slowDown(1));
  room.ticks.now += 1;
  refused(await send(), badToken('missing'));
  refused(await send(), slowDown(3));
  room.ticks.now += 3_600_000;
  assert.equal(await burst(send, 21), 20);
});

test('failed and open requests of an address count together', async (t) => {
  const room = await newRoom(t);
  const ana = await joined(room, 'ana');
  const code = await invite(room, ana.id);
  freeze(room);
  // Guesses share one count, whatever they guess.
  for (let sent = 0; sent < 18; sent += 1) {
    refused(await probe(room, secret('kc', String.fromCharCode(97 + sent))), badToken('unknown'));
  }
  refused(await join_(room, secret('inv')), badToken('invite-invalid'));
  refused(await anonymous(room), badToken('missing'));

  refused(await probe(room, secret('kc')), slowDown(3), 'unknown token');
  refused(await join_(room, code), slowDown(3), 'join');
  refused(await probe(room, ana.token), notYet, 'a valid token from the same address');
  refused(await anonymous(room, '192.0.2.1'), badToken('missing'), 'another address');
  room.ticks.now += 3000;
  ok(await join_(room, code));
});

test('health and requests refused before the token check are not counted', async (t) => {
  const room = await newRoom(t);
  freeze(room);
  for (let sent = 0; sent < 25; sent += 1) {
    ok(await call(room, 'GET /v1/health'));
    const headers = { Host: 'evil.example' };
    refused(await raw(room, { path: '/v1/join', headers }), invalid(null, 'not-allowed'));
    refused(await raw(room, { path: '/v1/join', body: '{' }), invalid(null, NOT_JSON));
  }
  assert.equal(await burst(() => anonymous(room), 21), 20);
  ok(await call(room, 'GET /v1/health'));
});

test('the setup code cannot be guessed quickly', async (t) => {
  const running = await newServer(t);
  freeze(running);
  const body = { setupCode: secret('setup'), ownerName: 'sam', settings: SETTINGS };
  assert.equal(await burst(() => call(running, 'POST /v1/room', { body }), 21), 20);
});

const ONE = [
  ['127.0.0.1', '::ffff:127.0.0.1'],
  ['192.0.2.1', '::ffff:192.0.2.1'],
  ['2001:db8:1:2::1', '2001:db8:1:2:ffff:ffff:ffff:ffff'],
  ['2001:db8::1', '2001:db8:0:0:5::1'],
] as const;
for (const [first, second] of ONE) {
  test(`${first} and ${second} count as one`, async (t) => {
    const room = await newRoom(t);
    freeze(room);
    await burst(() => anonymous(room, first), 21);
    refused(await anonymous(room, second), slowDown(3));
  });
}

const APART = [
  ['192.0.2.1', '192.0.2.2'],
  // An IPv4 address inside an IPv6 one is not a /64.
  ['::ffff:192.0.2.1', '::ffff:192.0.2.2'],
  ['2001:db8:1:2::1', '2001:db8:1:3::1'],
  ['2001:db8::1', '2001:db8:0:1::1'],
  ['127.0.0.1', '192.0.2.1'],
] as const;
for (const [first, second] of APART) {
  test(`${first} and ${second} count apart`, async (t) => {
    const room = await newRoom(t);
    freeze(room);
    await burst(() => anonymous(room, first), 21);
    refused(await anonymous(room, second), badToken('missing'));
  });
}

/** Well above any sensible table, and still quick. The specification gives no number. */
const ADDRESSES = 5_500;
const MOST_COUNTED = 5_000;

test('the counts of many addresses do not fill the memory', async (t) => {
  const room = await newRoom(t);
  freeze(room);
  let largest = 0;
  const { set } = Map.prototype;
  Map.prototype.set = function (...args) {
    const result = set.apply(this, args);
    largest = Math.max(largest, this.size);
    return result;
  };
  const agent = new Agent({ keepAlive: true, maxSockets: 50 });
  const statuses = new Set<number | undefined>();
  const send = (index: number) =>
    new Promise<void>((done, fail) => {
      const from = `10.${index >> 16}.${(index >> 8) & 255}.${index & 255}`;
      const headers = { 'Koala-Version': '1.0', [FROM]: from };
      request({ host: '127.0.0.1', port: room.port, path: '/v1/goal', agent, headers })
        .on('response', (response) => {
          statuses.add(response.statusCode);
          response.resume().on('end', done);
        })
        .on('error', fail)
        .end();
    });
  try {
    let next = 0;
    const worker = async () => {
      while (next < ADDRESSES) await send(next++);
    };
    await Promise.all(Array.from({ length: 50 }, worker));
  } finally {
    Map.prototype.set = set;
    agent.destroy();
  }
  assert.ok(largest > 100, `this test finds the counts in a Map: ${largest}`);
  assert.ok(largest <= MOST_COUNTED, `${largest} counts are kept`);
  for (const status of statuses) assert.ok(status === 401 || status === 429, String(status));
  // Someone with a token never notices.
  refused(await probe(room, room.owner.token), notYet);
});
