/** KC-111. The body of a request: its size, its form, and clients that break off. */
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { test } from 'node:test';

import { LIMITS, parseRequest } from '@koalacode/core';

import { dump, SETTINGS } from './helpers.ts';
import {
  type Answer,
  badToken,
  exchange,
  failureOf,
  invalid,
  joined,
  NOT_JSON,
  newRoom,
  newServer,
  notYet,
  ok,
  probe,
  type RawOptions,
  type Running,
  raw,
  refused,
  refusedAs,
  secret,
  until,
} from './http-helpers.ts';

const tooLarge = invalid(null, 'too-large');
const notJson = invalid(null, NOT_JSON);
/** The body was read and understood. The code in it is wrong. */
const understood = badToken('invite-invalid');

const JOIN = JSON.stringify({ inviteCode: secret('inv') });
const join = (room: Running, body: RawOptions['body'], options: Partial<RawOptions> = {}) =>
  raw(room, { path: '/v1/join', ...(body === undefined ? {} : { body }), ...options });

/** Valid JSON of exactly this many bytes. */
const padded = (bytes: number) => JOIN + ' '.repeat(bytes - JOIN.length);

test('the largest body is read, and one byte more is refused', async (t) => {
  const room = await newRoom(t);
  const body = padded(LIMITS.bodyBytes);
  refused(await join(room, body), understood);
  refused(await join(room, [body.slice(0, 1000), body.slice(1000)]), understood, 'in chunks');
  const over = padded(LIMITS.bodyBytes + 1);
  refused(await join(room, over), tooLarge);
  refused(await join(room, [over.slice(0, 1000), over.slice(1000)]), tooLarge, 'in chunks');
});

test('the size is counted in bytes, not in characters', async (t) => {
  const room = await newRoom(t);
  const text = JSON.stringify({ inviteCode: 'ü'.repeat(LIMITS.bodyBytes / 2) });
  assert.ok(text.length < LIMITS.bodyBytes);
  refused(await join(room, text), tooLarge);
});

test('a body that is too large is refused before it has ended', async (t) => {
  const room = await newRoom(t);
  const cases: [string, RawOptions['body'], string | undefined][] = [
    ['a Content-Length over the limit, and no body', '', String(LIMITS.bodyBytes + 1)],
    ['a Content-Length far over the limit', '{', '99999999999'],
    ['too many bytes in chunks', [padded(LIMITS.bodyBytes + 1)], undefined],
  ];
  for (const [name, body, length] of cases) {
    const headers = length === undefined ? {} : { 'Content-Length': length };
    refused(await join(room, body, { headers, unfinished: true }), tooLarge, name);
  }
  refused(await probe(room, room.owner.token), notYet, 'the server goes on');
});

test('a client that sends far too much gets its answer, and can go on', async (t) => {
  const room = await newRoom(t);
  const socket = connect(room.port, '127.0.0.1');
  t.after(() => socket.destroy());
  let text = '';
  socket.setEncoding('utf8').on('data', (part: string) => {
    text += part;
  });
  let error: Error | undefined;
  socket.on('error', (thrown) => {
    error = thrown;
  });
  const head = [`Host: 127.0.0.1:${room.port}`, 'Koala-Version: 1.0', ''].join('\r\n');
  socket.write(`POST /v1/join HTTP/1.1\r\n${head}Transfer-Encoding: chunked\r\n\r\n`);
  const size = LIMITS.bodyBytes.toString(16);
  for (let sent = 0; sent < 40; sent += 1) {
    socket.write(`${size}\r\n${' '.repeat(LIMITS.bodyBytes)}\r\n`);
  }
  socket.write(`0\r\n\r\nGET /v1/health HTTP/1.1\r\n${head}\r\n`);
  await until(() => error !== undefined || /too-large[\s\S]* 200 OK/.test(text), 'both answers');
  assert.equal(error, undefined);
});

test('bytes after a Content-Length that is too low are not part of the body', async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  const head = [
    'POST /v1/members HTTP/1.1',
    `Host: 127.0.0.1:${room.port}`,
    `Authorization: Bearer ${token}`,
    'Koala-Version: 1.0',
    'Koala-Client: cli',
    'Content-Type: application/json',
  ];
  const body = '{"name":"ana","role":"viewer"}';
  const before = dump(room.raw());
  const text = await exchange(
    room.port,
    [...head, 'Content-Length: 10', 'Connection: close', '', body].join('\r\n'),
  );
  assert.match(text, /^HTTP\/1\.1 400 /);
  // Two lengths could be read in two ways.
  const both = ['Content-Length: 5', 'Transfer-Encoding: chunked'];
  const smuggled = await exchange(room.port, [...head, ...both, '', '0', '', body].join('\r\n'));
  assert.doesNotMatch(smuggled, / 200 /);
  assert.deepEqual(dump(room.raw()), before);
});

test('text that is not JSON is refused', async (t) => {
  const room = await newRoom(t);
  const texts = ['{', 'hello', "{'inviteCode':'x'}", `${JOIN}x`, `${JOIN}${JOIN}`, ' ', 'NaN'];
  for (const text of texts) refused(await join(room, text), notJson, text);
  // Bytes that are not UTF-8 would be converted without a word.
  const running = await newServer(t);
  const { setupCode } = running.server;
  const settings = { ...SETTINGS, roomName: 'Gum tree ?' };
  const body = Buffer.from(JSON.stringify({ setupCode, ownerName: 'sam', settings }));
  body[body.indexOf('?')] = 0xff;
  refused(await raw(running, { path: '/v1/room', body }), notJson, 'not UTF-8');
});

test('JSON of another shape is refused as core says', async (t) => {
  const room = await newRoom(t);
  const texts = [
    'null',
    '[]',
    '0',
    '"x"',
    '{}',
    '{"inviteCode":null}',
    '{"inviteCode":5}',
    `{"inviteCode":"${'x'.repeat(257)}"}`,
    `{"__proto__":{"inviteCode":"${secret('inv')}"}}`,
    `{"inviteCode":"${secret('inv')}","__proto__":{"admin":true}}`,
    `{"inviteCode":"${secret('inv')}","constructor":{"prototype":{}}}`,
    `${'['.repeat(50_000)}${']'.repeat(50_000)}`,
  ];
  for (const text of texts) {
    const expected = failureOf(parseRequest('POST /v1/join', JSON.parse(text)));
    refused(await join(room, text), expected, text.slice(0, 60));
  }
  const missing = failureOf(parseRequest('POST /v1/join', undefined));
  refused(await join(room, undefined), missing, 'no body');
  refused(await join(room, '', { headers: { 'Content-Type': undefined } }), missing, 'empty body');
  assert.equal(({} as { admin?: boolean }).admin, undefined);
});

test('an endpoint that takes no body refuses one', async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  const sent = { method: 'GET', path: '/v1/goal', token, body: '{}' };
  const expected = failureOf(parseRequest('GET /v1/goal', {}));
  const answer = await raw(room, { ...sent, path: '/v1/health' });
  refused(answer, expected);
});

test('a body has to say that it is JSON', async (t) => {
  const room = await newRoom(t);
  const typed = (type: string | undefined) =>
    join(room, JOIN, { headers: { 'Content-Type': type } });
  for (const type of ['application/json', 'Application/JSON', 'application/json; charset=utf-8']) {
    refused(await typed(type), understood, type);
  }
  const wrong = [
    undefined,
    '',
    'text/plain',
    'application/x-www-form-urlencoded',
    'multipart/form-data; boundary=x',
    'application/jsonp',
    'text/plain; application/json',
    'text/plain, application/json',
    'application/json; charset=utf-16',
  ];
  for (const type of wrong) {
    const answer: Answer = await typed(type);
    refusedAs(answer, 'invalidInput', type);
    assert.equal(answer.status, 400);
  }
});

test('a client that breaks off changes nothing, and the server goes on', async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  await joined(room, 'ana');
  const before = dump(room.raw());
  const head = `POST /v1/members HTTP/1.1\r\nHost: 127.0.0.1:${room.port}\r\nAuthorization: Bearer ${token}\r\nKoala-Version: 1.0\r\nKoala-Client: cli\r\nContent-Type: application/json\r\n`;
  const body = '{"name":"kim","role":"viewer"}';
  const parts = [
    head,
    `${head}Content-Length: 500\r\n\r\n${body}`,
    `${head}Transfer-Encoding: chunked\r\n\r\n1e\r\n${body}\r\n`,
    `${head}Transfer-Encoding: chunked\r\n\r\nzz\r\n${body}`,
  ];
  for (const part of parts) {
    for (const how of ['end', 'resetAndDestroy'] as const) {
      await new Promise<void>((done) => {
        const socket = connect(room.port, '127.0.0.1', () => {
          socket.write(part, () => setTimeout(() => socket[how](), 10));
        });
        socket.on('error', () => {});
        socket.on('close', () => done());
        socket.resume();
      });
    }
  }
  refused(await probe(room, token), notYet);
  assert.deepEqual(dump(room.raw()), before);
  // Nobody got an answer, so the log shows none, and no failure of the server.
  assert.equal(room.log.length, room.answers.length);
  ok((await raw(room, { path: '/v1/members', token, body })) as never);
});
