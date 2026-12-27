/** KC-128. HTTPS for other computers, and plain HTTP for this one, on one port (D-118, point 4). */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type ConnectionOptions, connect as connectSecure } from 'node:tls';

import { HTTP_STATUS } from '@koalacode/core';

import { type LogEntry, type RunningServer, startServer } from '../src/index.ts';
import { SETTINGS } from './helpers.ts';
import {
  badToken,
  exchange,
  folderFor,
  invalid,
  newServer,
  raw,
  refused,
  started,
  within,
} from './http-helpers.ts';
import {
  ABSENT,
  certificate,
  type Door,
  fakeNetwork,
  freePort,
  gate,
  LIMIT,
  PRIVATE,
  reachedAt,
  refusedAt,
  secure,
  TAILNET,
  takenPort,
} from './start-helpers.ts';

/** The address for other members. */
const privateUrl = (server: RunningServer): unknown => Reflect.get(server, 'privateUrl');

const doorOf = (doors: Door[], host: string): Door =>
  doors.find((door) => door.host === host) ??
  assert.fail(`nothing listens on ${host}, only on: ${doors.map((door) => door.host).join(', ')}`);

const roomBody = (setupCode: string | null) =>
  JSON.stringify({ setupCode, ownerName: 'sam', settings: SETTINGS });

const NAMES = ['den.example', 'attic.example'];

/** What `startServer` needs for HTTPS on `host`. */
function secureOptions(t: TestContext, host: string, port: number) {
  const { cert, key } = certificate(folderFor(t), 'den', NAMES);
  return { host, port, allowedHosts: NAMES, tls: { cert, key } };
}

/** A server on `host`, and the ways to reach it at both of its addresses. */
async function both(t: TestContext, host: string, port: number, log: LogEntry[] = []) {
  const doors = await fakeNetwork(t);
  const options = secureOptions(t, host, port);
  const over = { ...options, log: (entry: LogEntry) => log.push(entry) };
  const { server, file } = await newServer(t, over);
  const [away, here] = [doorOf(doors, host), doorOf(doors, '127.0.0.1')];
  return { server, file, doors, away, here, ca: options.tls.cert };
}

test('HTTPS for others and plain HTTP here: one port, one room and the same checks', async (t) => {
  for (const [host, port] of [
    [PRIVATE, 0],
    [TAILNET, await freePort()],
  ] as const) {
    await t.test(`${host}, port ${port === 0 ? 'chosen by the system' : 'given'}`, async (t) => {
      const log: LogEntry[] = [];
      const { server, doors, away, here, ca } = await both(t, host, port, log);
      assert.equal(doors.length, 2);
      assert.equal(away.port, here.port);
      if (port !== 0) assert.equal(here.port, port);
      assert.equal(server.url, `http://127.0.0.1:${here.port}`);
      assert.equal(privateUrl(server), `https://den.example:${here.port}`);
      for (const door of [away, here]) {
        const { headersTimeout, requestTimeout, maxConnections } = door.server as Server;
        assert.deepEqual([headersTimeout, requestTimeout, maxConnections], [10_000, 30_000, 200]);
        assert.equal(Reflect.get(door.server, 'connectionsCheckingInterval'), 1000);
      }

      const near = reachedAt(here.reach());
      for (const name of NAMES) assert.equal((await secure(away, { name, ca })).status, 200, name);
      const plain = `GET /v1/health HTTP/1.1\r\nHost: den.example:${here.port}\r\n\r\n`;
      assert.doesNotMatch(
        await exchange(away.reach(), plain),
        /200 OK/,
        'plain HTTP from elsewhere',
      );

      const body = roomBody(server.setupCode);
      const room = { name: 'den.example', ca, method: 'POST', path: '/v1/room', body };
      refused(await secure(away, room), badToken('setup-invalid'), 'the code, from elsewhere');
      assert.equal((await raw(near, { path: '/v1/room', body })).status, 200);
      const { text } = await secure(away, { name: 'den.example', ca });
      assert.equal(JSON.parse(text).roomReady, true, 'both have the same room');
      assert.deepEqual(
        log.map(({ endpoint, status }) => `${endpoint} ${status}`),
        [
          'GET /v1/health 200',
          'GET /v1/health 200',
          `POST /v1/room ${HTTP_STATUS.tokenInvalid}`,
          'POST /v1/room 200',
          'GET /v1/health 200',
        ],
      );
    });
  }
  await t.test('an address of this computer only', async (t) => {
    const doors = await fakeNetwork(t);
    for (const host of [undefined, '127.0.0.1', 'localhost']) {
      const { server } = await newServer(t, host === undefined ? {} : { host });
      assert.equal(privateUrl(server), null, host);
    }
    assert.equal(doors.length, 3);
  });
});

test('an old version of TLS is refused', async (t) => {
  const { away, ca } = await both(t, PRIVATE, 0);
  const versionWith = (over: ConnectionOptions) =>
    new Promise((done) => {
      const at = { host: '127.0.0.1', port: away.reach(), servername: 'den.example', ca };
      const socket = connectSecure({ ...at, ...over }, () => {
        done(socket.getProtocol());
        socket.destroy();
      });
      socket.on('error', (error: NodeJS.ErrnoException) => done(error.code));
    });
  // The client agrees to anything, so only the server can refuse.
  const old = { minVersion: 'TLSv1', ciphers: 'DEFAULT@SECLEVEL=0' } as const;
  for (const maxVersion of ['TLSv1', 'TLSv1.1'] as const) {
    const refusal = 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION';
    assert.equal(await versionWith({ ...old, maxVersion }), refusal, maxVersion);
  }
  assert.equal(await versionWith({ maxVersion: 'TLSv1.2' }), 'TLSv1.2');
  assert.equal(await versionWith({}), 'TLSv1.3');
});

test('an Origin needs the scheme of the address it came to', async (t) => {
  const { away, here, ca } = await both(t, PRIVATE, 0);
  const { port } = here;
  const far = (Origin: string, Host = `den.example:${port}`) =>
    secure(away, { name: 'den.example', ca, headers: { Origin, Host } });
  const near = (Origin: string) =>
    raw(reachedAt(here.reach()), { method: 'GET', path: '/v1/health', headers: { Origin } });
  assert.equal((await far(`https://den.example:${port}`)).status, 200);
  assert.equal((await near(`http://127.0.0.1:${port}`)).status, 200);
  const notAllowed = invalid(null, 'not-allowed');
  refused(await far(`http://den.example:${port}`), notAllowed, 'http, but it came with HTTPS');
  refused(await near(`https://127.0.0.1:${port}`), notAllowed, 'https, but it came without');
  refused(await far(`https://attic.example:${port}`), notAllowed, 'another name of the server');
  const evil = `evil.example:${port}`;
  refused(await far(`https://${evil}`, evil), notAllowed, 'a name that is not expected');
});

test('closing finishes the requests at both addresses, then nobody listens', async (t) => {
  const { server, file, away, here, ca } = await both(t, PRIVATE, 0);
  const ports = [away.reach(), here.reach()];
  const { opened: hold, open } = gate();
  const body = roomBody(server.setupCode);
  const arrived = [away, here].map(
    (door) => new Promise((done) => door.server.once('request', done)),
  );
  const [path, method] = ['/v1/room', 'POST'];
  const far = secure(away, { name: 'den.example', ca, method, path, body, hold });
  const near = raw(reachedAt(here.reach()), { path, body, hold });
  await within(Promise.all(arrived), 'the requests', LIMIT);
  // It never says anything, not even to agree on a key.
  const accepted = once(away.server, 'connection');
  const silent = connect(away.reach(), '127.0.0.1');
  silent.on('error', () => {});
  await within(accepted, 'the silent client', LIMIT);
  let closed = false;
  const closing = server.close().then(() => {
    closed = true;
  });
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(closed, false, 'two requests are still running');
  open();
  refused(await far, badToken('setup-invalid'));
  assert.equal((await near).status, 200);
  // Later, cleaning up would wait for it.
  await within(closing, 'closing', LIMIT).finally(() => silent.destroy());
  assert.deepEqual(await Promise.all(ports.map(refusedAt)), ['ECONNREFUSED', 'ECONNREFUSED']);
  assert.equal(existsSync(`${file}-wal`), false, 'the store is closed');
});

test('when one of the two addresses fails, the other one is closed too', async (t) => {
  const file = join(folderFor(t), 'room.db');
  const doors = await fakeNetwork(t);
  const taken = await takenPort(t);
  const cases = [
    { host: PRIVATE, port: taken, code: 'portInUse' },
    { host: ABSENT, port: await freePort(), code: 'cannotListen' },
    { host: ABSENT, port: 0, code: 'cannotListen' },
  ];
  for (const { host, port, code } of cases) {
    const before = doors.length;
    const options = { file, ...secureOptions(t, host, port) };
    const result = await startServer(options);
    if (result.ok) await result.value.close();
    assert.equal(result.ok ? 'it started' : result.code, code, `${host}, port ${port}`);
    for (const door of doors.slice(before)) assert.equal(door.server.listening, false, door.host);
    if (host === ABSENT && port !== 0) assert.equal(await refusedAt(port), 'ECONNREFUSED');
    assert.equal(existsSync(`${file}-wal`), false, 'the store is closed');
    await (await started({ file })).close();
  }
});
