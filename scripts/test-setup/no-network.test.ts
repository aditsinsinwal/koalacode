/** KC-001. Tests cannot reach the network, and loopback still works. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { Agent, createServer, get } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { test } from 'node:test';

const blocked = { code: 'NETWORK_BLOCKED' };

test('fetch to another host is blocked', async () => {
  await assert.rejects(fetch('http://example.com/'), (error: Error) => {
    assert.equal((error.cause as { code?: string }).code, blocked.code);
    return true;
  });
});

test('sockets and DNS lookups are blocked', async () => {
  const sockets = [connect(80, '192.0.2.1'), connect({ port: 80, host: 'example.com' })];
  const errors = await Promise.all(
    sockets.map((socket) => new Promise((done) => socket.once('error', done))),
  );
  for (const error of errors) assert.equal((error as { code?: string }).code, blocked.code);
  await assert.rejects(lookup('example.com'), blocked);
});

test('options without a prototype, as an agent of node:http passes them, are checked too', async () => {
  for (const host of ['192.0.2.1', 'example.com']) {
    const socket = connect(Object.assign(Object.create(null), { port: 80, host }));
    const error = await new Promise((done) => socket.once('error', done));
    assert.equal((error as { code?: string }).code, blocked.code, host);
  }
  const server = createServer((_, response) => response.end('ok')).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const { port } = server.address() as AddressInfo;
  const agent = new Agent({ keepAlive: true });
  const status = await new Promise((done, fail) => {
    const sent = get({ host: '127.0.0.1', port, agent });
    sent.on('response', (response) => done(response.resume().statusCode));
    sent.on('error', fail);
  });
  assert.equal(status, 200);
  agent.destroy();
  server.close();
});

test('child Node processes are blocked too', () => {
  const script = `fetch('http://192.0.2.1/').catch((e) => console.log(e.cause.code))`;
  const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(child.stdout.trim(), blocked.code);
});

test('loopback works', async () => {
  const server = createServer((_, response) => response.end('ok')).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const { port } = server.address() as AddressInfo;
  for (const host of ['127.0.0.1', 'localhost']) {
    assert.equal(await (await fetch(`http://${host}:${port}/`)).text(), 'ok');
  }
  server.close();
});
