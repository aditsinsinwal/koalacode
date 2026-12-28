/** KC-111. KC-127. Web pages can't use the API: the Host and Origin headers, also after DNS rebinding. */
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { startServer } from '../src/index.ts';
import { dump, SETTINGS } from './helpers.ts';
import {
  call,
  createRoom,
  folderFor,
  invalid,
  newRoom,
  newServer,
  ok,
  type Running,
  raw,
  refused,
} from './http-helpers.ts';

const notAllowed = invalid(null, 'not-allowed');
const withHost = (room: Running, Host: string, headers = {}) =>
  raw(room, { method: 'GET', path: '/v1/health', headers: { Host, ...headers } });

test('the names of this machine are expected, with the port', async (t) => {
  const room = await newServer(t);
  for (const name of ['127.0.0.1', 'localhost', 'LocalHost', '[::1]']) {
    const answer = await withHost(room, `${name}:${room.port}`);
    assert.equal(answer.status, 200, name);
  }
});

test('any other Host is refused', async (t) => {
  const room = await newServer(t);
  const { port } = room;
  const hosts = [
    'evil.example',
    `evil.example:${port}`,
    // Names that resolve to this machine.
    `127.0.0.1.evil.example:${port}`,
    `localhost.evil.example:${port}`,
    `evil-localhost:${port}`,
    `evil.example#localhost:${port}`,
    `localhost:${port}@evil.example`,
    `localhost:${port}, evil.example`,
    `localhost:${port}x`,
    `192.0.2.1:${port}`,
    `[2001:db8::1]:${port}`,
    `0.0.0.0:${port}`,
    '[::1',
    '__proto__',
  ];
  for (const host of hosts) refused(await withHost(room, host), notAllowed, host);
  // Behind a proxy or not, only Host counts.
  const forwarded = { 'X-Forwarded-Host': 'localhost', Forwarded: 'host=localhost' };
  refused(await withHost(room, 'evil.example', forwarded), notAllowed);
});

test('a rebinding page cannot make the room, even with the setup code', async (t) => {
  const room = await newServer(t);
  const { setupCode } = room.server;
  const body = JSON.stringify({ setupCode, ownerName: 'sam', settings: SETTINGS });
  for (const headers of [
    { Host: `evil.example:${room.port}` },
    { Origin: 'http://evil.example' },
  ]) {
    refused(await raw(room, { path: '/v1/room', body, headers }), notAllowed);
  }
  assert.equal(
    room.store().read((tx) => tx.room()),
    null,
  );
  ok(await createRoom(room));
});

test('no page from elsewhere may call, whatever its token', async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  const before = dump(room.raw());
  const { port } = room;
  const origins = [
    'http://evil.example',
    `http://evil.example:${port}`,
    'null',
    '',
    'file://',
    // This machine, but another server or another scheme.
    'http://127.0.0.1',
    `http://127.0.0.1:${port}0`,
    `http://localhost:${port}`,
    `https://127.0.0.1:${port}`,
    `127.0.0.1:${port}`,
    `http://127.0.0.1:${port}/`,
    `http://127.0.0.1:${port}, http://evil.example`,
  ];
  for (const Origin of origins) {
    refused(await withHost(room, `127.0.0.1:${room.port}`, { Origin }), notAllowed, Origin);
    const body = { name: 'ana', role: 'viewer' } as const;
    const headers = { Origin };
    refused(await call(room, 'POST /v1/members', { token, body, headers }), notAllowed, Origin);
  }
  assert.deepEqual(dump(room.raw()), before);
});

test("the server's own pages may call, by the name they were opened with", async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  for (const name of ['127.0.0.1', 'localhost', '[::1]']) {
    const host = `${name}:${room.port}`;
    assert.equal((await withHost(room, host, { Origin: `http://${host}` })).status, 200, name);
  }
  const headers = { Origin: room.server.url };
  const body = { name: 'ana', role: 'viewer' } as const;
  ok(await call(room, 'POST /v1/members', { token, body, headers }));
  // A page that got here through DNS has the same origin as its Host.
  const evil = `evil.example:${room.port}`;
  refused(await withHost(room, evil, { Origin: `http://${evil}` }), notAllowed);
});

test('more names can be allowed, and the others stay refused', async (t) => {
  const room = await newServer(t, { allowedHosts: ['room.example', '192.0.2.1'] });
  for (const name of ['room.example', 'Room.Example', '192.0.2.1', '127.0.0.1', 'localhost']) {
    const answer = await withHost(room, `${name}:${room.port}`);
    assert.equal(answer.status, 200, name);
  }
  for (const name of ['evil.example', 'x.room.example', 'room.example.evil.example', '192.0.2.2']) {
    refused(await withHost(room, `${name}:${room.port}`), notAllowed, name);
  }
});

const hasIpv6 = Object.values(networkInterfaces()).some((list) =>
  list?.some(({ address }) => address === '::1'),
);
test('a server on the IPv6 loopback address', { skip: !hasIpv6 }, async (t) => {
  const room = await newServer(t, { host: '::1' });
  assert.equal(room.server.url, `http://[::1]:${room.port}`);
  ok(await call(room, 'GET /v1/health'));
  ok(await createRoom(room));
});

test('this computer in another spelling needs no TLS either', async (t) => {
  for (const host of ['127.1.2.3', '0:0:0:0:0:0:0:1', '::ffff:7f00:1']) {
    const result = await startServer({ file: join(folderFor(t), 'room.db'), host });
    if (result.ok) await result.value.close();
    // Not every system can listen on each of these, and that is another answer.
    else assert.equal(result.code, 'cannotListen', host);
  }
});
