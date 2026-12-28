/** KC-111. KC-152. Starting, stopping, starting again on the same file, and what the server never does. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect, createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';

import { startServer } from '../src/index.ts';
import { SETTINGS } from './helpers.ts';
import {
  badToken,
  call,
  createRoom,
  events,
  folderFor,
  invited,
  join_,
  joined,
  listening,
  newRoom,
  newServer,
  notYet,
  ok,
  probe,
  refused,
  revoke,
  type StartOptions,
  started,
  within,
  works,
} from './http-helpers.ts';

/** The code that starting fails with. A server that starts after all is stopped again. */
async function startFails(options: StartOptions): Promise<string> {
  const result = await startServer(options);
  if (!result.ok) {
    assert.deepEqual(Object.keys(result).sort(), ['code', 'ok']);
    assert.equal(existsSync(`${options.file}-wal`), false, 'the store is closed');
    return result.code;
  }
  await result.value.close();
  return assert.fail(`it started: ${result.value.url}`);
}

const newFile = (t: TestContext) => join(folderFor(t), 'room.db');

test('it listens on 127.0.0.1 and on a free port', async (t) => {
  const [one, two] = [await newServer(t), await newServer(t)];
  for (const { server, port } of [one, two]) {
    assert.equal(server.url, `http://127.0.0.1:${port}`);
    assert.ok(port > 0);
  }
  assert.notEqual(one.port, two.port);
  const address = listening.at(-1)?.address();
  assert.ok(typeof address === 'object');
  assert.equal(address?.address, '127.0.0.1');
});

test('a host that is not loopback needs the flag', async (t) => {
  const file = newFile(t);
  // '' and '0' are every address of the machine.
  const hosts = ['0.0.0.0', '::', '', '0', '192.0.2.1', '2001:db8::1', '127.0.0.1.evil.example'];
  for (const host of hosts) {
    assert.equal(await startFails({ file, host }), 'notPrivate', host);
    assert.equal(await startFails({ file, host, privateNetwork: false }), 'notPrivate', host);
  }
  assert.equal(await startFails({ file, host: '192.0.2.1', allowedHosts: ['a'] }), 'notPrivate');
});

test('a host that stands for every address needs the names to expect', async (t) => {
  const flag = { file: newFile(t), privateNetwork: true };
  for (const host of ['0.0.0.0', '::', '', '0', '0.0', '::0', '::ffff:0.0.0.0']) {
    assert.equal(await startFails({ ...flag, host }), 'noAllowedHosts', host);
    assert.equal(await startFails({ ...flag, host, allowedHosts: [] }), 'noAllowedHosts', host);
  }
});

test('an address that this machine does not have', async (t) => {
  const options = { file: newFile(t), host: '192.0.2.1', privateNetwork: true };
  assert.equal(await startFails(options), 'cannotListen');
});

test('a port that is in use, or is not a port', async (t) => {
  const file = newFile(t);
  const other = createServer().listen(0, '127.0.0.1');
  t.after(() => other.close());
  await new Promise((done) => other.once('listening', done));
  const address = other.address();
  assert.ok(typeof address === 'object' && address !== null);
  const { port } = address;
  assert.equal(await startFails({ file, port }), 'portInUse');
  await new Promise((done) => other.close(done));
  const server = await started({ file, port });
  assert.equal(server.url, `http://127.0.0.1:${port}`);
  await server.close();
  assert.equal(await startFails({ file, port: 70_000 }), 'cannotListen');
});

test('a file that cannot be used gives the code of the store', async (t) => {
  const folder = folderFor(t);
  const file = join(folder, 'notes.txt');
  writeFileSync(file, 'hello');
  assert.equal(await startFails({ file }), 'storeDamaged');
  assert.equal(await startFails({ file: join(folder, 'missing', 'room.db') }), 'storeUnavailable');
});

test('slow clients and many connections have a limit', async (t) => {
  await newServer(t);
  const server = listening.at(-1) ?? assert.fail('it is not a node:http server');
  assert.equal(server.headersTimeout, 10_000);
  assert.equal(server.requestTimeout, 30_000);
  assert.equal(server.maxConnections, 200);
  // Node looks for slow clients this often. Its own default is 30 seconds.
  assert.equal(Reflect.get(server, 'connectionsCheckingInterval'), 1000);
});

test('one address gets 150 connections, and others still get in', async (t) => {
  const { port } = await newServer(t);
  let from = '192.0.2.1';
  listening.at(-1)?.prependListener('connection', (socket: Socket) => {
    Object.defineProperty(socket, 'remoteAddress', { value: from });
  });
  const open = async () => {
    const socket = connect(port, '127.0.0.1');
    t.after(() => socket.destroy());
    socket.on('error', () => {});
    const ended = new Promise<string>((done) => socket.on('close', () => done('closed')));
    const answered = new Promise<string>((done) => socket.once('data', () => done('answered')));
    socket.write('GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
    const what = await within(Promise.race([ended, answered]), 'an answer or the end');
    return { socket, what };
  };
  const held = [];
  for (let count = 0; count < 150; count += 1) held.push(await open());
  assert.deepEqual(new Set(held.map(({ what }) => what)), new Set(['answered']));
  assert.equal((await open()).what, 'closed', 'the 151st');
  assert.equal((await open()).what, 'closed', 'one that was closed took no place');
  from = '192.0.2.2';
  assert.equal((await open()).what, 'answered', 'another address');
  from = '192.0.2.1';
  held[0]?.socket.destroy();
  const later = async () => (await open()).what === 'answered';
  let free = false;
  for (let tries = 0; tries < 50 && !free; tries += 1) free = await later();
  assert.ok(free, 'a place that became free');
});

// Stopping.

test('closing waits for a request that is running', async (t) => {
  const room = await newRoom(t);
  const body = '{"name":"ana","role":"viewer"}';
  let closed = false;
  let answer = '';
  const running = request({
    host: '127.0.0.1',
    port: room.port,
    agent: false,
    method: 'POST',
    path: '/v1/members',
    headers: {
      Authorization: `Bearer ${room.owner.token}`,
      'Koala-Version': '1.0',
      'Koala-Client': 'cli',
      'Content-Type': 'application/json',
      'Content-Length': body.length,
    },
  });
  const status = new Promise((done) => {
    running.on('error', (error) => done(String(error)));
    running.on('response', (response) => {
      response.on('data', (part) => {
        answer += part;
      });
      response.on('end', () => done(response.statusCode));
    });
  });
  const arrived = new Promise((done) => listening.at(-1)?.once('request', done));
  running.write(body.slice(0, 10));
  await within(arrived, 'the request');
  const closing = room.server.close().then(() => {
    closed = true;
  });
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(closed, false, 'the request is still running');
  running.end(body.slice(10));
  assert.equal(await status, 200, answer);
  await within(closing, 'closing');
  assert.equal(existsSync(`${room.file}-wal`), false, 'the store is closed');
  const kinds = events(room).map(({ kind }) => kind);
  assert.equal(kinds.at(-1), 'member.invited');
});

test('closing does not wait for connections that ask nothing', async (t) => {
  const running = await newServer(t);
  const silent = connect(running.port, '127.0.0.1');
  silent.on('error', () => {});
  await new Promise((done) => silent.once('connect', done));
  // `fetch` keeps its connection for the next request.
  ok(await call(running, 'GET /v1/health'));
  await within(running.server.close(), 'closing', 2000).finally(() => silent.destroy());
});

test('closing twice is safe, and nobody listens afterwards', async (t) => {
  const running = await newServer(t);
  const { server, port, file } = running;
  await assert.doesNotReject(async () => {
    await Promise.all([server.close(), server.close()]);
    await server.close();
  });
  const refusedBy = await new Promise((done) => {
    const socket = connect(port, '127.0.0.1');
    socket.on('connect', () => done('nobody'));
    socket.on('error', (error) => done((error as Error & { code?: string }).code));
  });
  assert.equal(refusedBy, 'ECONNREFUSED');
  await (await started({ file, port })).close();
});

// Starting again.

test('without a room, each start has its own setup code', async (t) => {
  const running = await newServer(t);
  const first = running.server.setupCode ?? assert.fail('no setup code');
  await running.restart();
  assert.notEqual(running.server.setupCode, first);
  refused(await createRoom(running, { setupCode: first }), badToken('setup-invalid'));
  ok(await createRoom(running));
});

test('after a start on the same file, everyone can go on', async (t) => {
  const room = await newRoom(t);
  const [ana, kim] = [await joined(room, 'ana'), await joined(room, 'kim')];
  const pending = await invited(room, 'zoe');
  const used = await invited(room, 'max');
  ok(await join_(room, used.code));
  ok(await revoke(room, kim.id));
  await room.restart();

  assert.equal(room.server.setupCode, null);
  await works(room, room.owner.token);
  await works(room, ana.token);
  refused(await probe(room, kim.token), badToken('revoked'));
  refused(await join_(room, used.code), badToken('invite-invalid'));
  await works(room, ok(await join_(room, pending.code)).token);
  await joined(room, 'eva');
  events(room);
});

// The defaults, in a process of its own.

test('it prints nothing, needs no options, and leaves nothing running', {
  timeout: 20_000,
}, (t) => {
  const file = newFile(t);
  const code = `
    import { startServer } from ${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)};
    const { ok, value: server } = await startServer({ file: ${JSON.stringify(file)} });
    if (!ok) throw new Error('did not start');
    const headers = {
      'Koala-Version': '1.0', 'Koala-Client': 'cli', 'Content-Type': 'application/json',
    };
    const send = async (path, body, token) => {
      const all = token ? { ...headers, Authorization: 'Bearer ' + token } : headers;
      const options = { method: 'POST', headers: all, body: JSON.stringify(body) };
      return await (await fetch(server.url + path, options)).json();
    };
    const settings = ${JSON.stringify(SETTINGS)};
    const wrong = await send('/v1/room', { setupCode: 'x', ownerName: 'sam', settings });
    const room = await send('/v1/room', { setupCode: server.setupCode, ownerName: 'sam', settings });
    const ana = await send('/v1/members', { name: 'ana', role: 'viewer' }, room.token);
    const lasts = Date.parse(ana.invite.expiresAt) - Date.now();
    await server.close();
    if (wrong.error.code !== 'tokenInvalid') throw new Error('wrong code');
    if (Math.abs(lasts - 72 * 3600_000) > 60_000) throw new Error('wrong clock: ' + lasts);`;
  const args = ['--disable-warning=ExperimentalWarning', '--input-type=module', '--eval', code];
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: '', stderr: '' });
});

test('a failure of the server says what the room chose for one', async (t) => {
  const room = await newRoom(t);
  room.raw().exec('drop table nudges');
  const broken = () => call(room, 'GET /v1/nudges', { token: room.owner.token });
  refused(await broken(), notYet);
  room.store().write((tx) => tx.saveSettings({ ...SETTINGS, failMode: 'closed' }));
  const params = { reason: 'server-error', failMode: 'closed' } as const;
  refused(await broken(), { code: 'roomUnreachable', params });
});

test('a log that fails does not stop the room', async (t) => {
  const log = () => {
    throw new Error('disk full');
  };
  const room = await newRoom(t, { log });
  await works(room, room.owner.token);
});

test('an error of the socket while it runs does not end the process', async (t) => {
  const running = await newServer(t);
  // What Node does when it can't accept a connection, for example with too many open files.
  listening.at(-1)?.emit('error', new Error('accept EMFILE'));
  ok(await call(running, 'GET /v1/health'));
});

test('while it closes, every answer ends its connection', async (t) => {
  const running = await newServer(t);
  const { port } = running;
  const server = listening.at(-1) ?? assert.fail('it is not a node:http server');
  const lines = ['GET /v1/health HTTP/1.1', `Host: 127.0.0.1:${port}`, '', ''].join('\r\n');
  // Both keep their connection open, and would go on with it.
  const open = () => {
    const socket = connect(port, '127.0.0.1');
    let text = '';
    socket.on('data', (part) => {
      text += part;
    });
    socket.on('error', () => {});
    const ended = new Promise<string>((done) => socket.on('close', () => done(text)));
    return { socket, ended, connected: new Promise((done) => socket.once('connect', done)) };
  };
  const [held, late] = [open(), open()];
  await Promise.all([held.connected, late.connected]);
  const arrived = new Promise((done) => server.once('request', done));
  held.socket.write(lines.replace('\r\n\r\n', '\r\nTransfer-Encoding: chunked\r\n\r\n'));
  await arrived;
  const closing = running.server.close();
  late.socket.write(lines);
  assert.match(await within(late.ended, 'the late answer'), /200 OK[\s\S]*\r\nConnection: close/);
  held.socket.write('0\r\n\r\n');
  assert.match(await within(held.ended, 'the answer'), /200 OK[\s\S]*\r\nConnection: close/);
  await within(closing, 'closing');
});

test('a store that opens but cannot be read', async (t) => {
  const clock = () => {
    throw new Error('no clock');
  };
  assert.equal(await startFails({ file: newFile(t), clock }), 'storeUnavailable');
});
