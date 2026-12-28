/** KC-111. KC-147. Secrets stay out of the file, the log, the events and the errors, and so do our own errors. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { ENDPOINTS } from '@koalacode/core';

import { dump, row, SETTINGS } from './helpers.ts';
import {
  type Answer,
  badToken,
  CLOCK_ERROR,
  call,
  createRoom,
  events,
  invalid,
  invite,
  invited,
  join_,
  joined,
  newRoom,
  newServer,
  ok,
  probe,
  type Room,
  type Running,
  raw,
  refused,
  revoke,
  secret,
  until,
  works,
} from './http-helpers.ts';

/** The ways a secret could be written: with its prefix, without it, and as its bytes. */
function forms(text: string): Buffer[] {
  const random = text.slice(text.indexOf('_') + 1);
  const bytes = Buffer.from(random, 'base64url');
  assert.equal(bytes.length, 32);
  return [random, bytes, bytes.toString('hex'), bytes.toString('base64')].map((form) =>
    Buffer.from(form),
  );
}
const holds = (text: string | Buffer, secrets: string[]) =>
  secrets.flatMap(forms).some((form) => Buffer.from(text).includes(form));

const saltOf = (room: Running): string => {
  const { value } = row(room.raw(), 'keys', "name = 'member_salt'");
  assert.ok(typeof value === 'string');
  return value;
};

/** The salt is made for the first session. */
async function begin(room: Room): Promise<void> {
  const body = { client: 'codex', model: 'unknown', worktree: null, branch: null } as const;
  const headers = { 'Koala-Client': 'codex' };
  const { token } = room.owner;
  ok(
    await call(room, 'POST /v1/sessions', {
      token,
      headers,
      body: { sessionId: 's_first', ...body },
    }),
  );
}

/** A room where everything happened once, with every secret that was made on the way. */
async function busyRoom(t: Parameters<typeof newServer>[0]) {
  const running = await newServer(t);
  const setupCode = running.server.setupCode ?? '';
  const { member, token } = ok(await createRoom(running));
  const room: Room = Object.assign(running, { owner: { id: member.id, token } });
  const secrets = [setupCode, token];
  await begin(room);
  const [ana, kim] = [await invited(room, 'ana'), await invited(room, 'kim')];
  secrets.push(ana.code, kim.code, ok(await join_(room, ana.code)).token);
  secrets.push(await invite(room, ana.id));
  ok(await revoke(room, ana.id));
  return { room, secrets, setupCode, token, unused: kim.code };
}

test('the file holds only hashes', async (t) => {
  const { room, secrets, token } = await busyRoom(t);
  const files = ['', '-wal'].map((end) => room.file + end);
  assert.ok(existsSync(files[1] ?? ''), 'the write-ahead log is there');
  for (const file of files) assert.equal(holds(readFileSync(file), secrets), false, file);
  await room.server.close();
  assert.equal(holds(readFileSync(room.file), secrets), false, 'after closing');

  // SHA-256 of a token, in whichever form it is kept.
  const stored = row(room.raw(), 'tokens', `member_id = '${room.owner.id}'`)['hash'];
  const digests = [token, token.slice(3)].map((text) => createHash('sha256').update(text).digest());
  const possible = digests.flatMap((digest) => [
    digest.toString('hex'),
    digest.toString('base64url'),
    digest.toString('base64'),
  ]);
  const shown = stored instanceof Uint8Array ? Buffer.from(stored).toString('hex') : String(stored);
  assert.ok(possible.includes(shown.replace(/^sha256:/, '')), 'a SHA-256 hash');
});

test('each room has a salt of 32 random bytes, which nobody is shown', async (t) => {
  const { room } = await busyRoom(t);
  const salt = saltOf(room);
  assert.match(salt, /^[\w-]{43}$/);
  const other = await newRoom(t);
  await begin(other);
  assert.notEqual(salt, saltOf(other));
  const shown = [...room.answers.map(({ text }) => text), events(room), room.log];
  assert.equal(holds(JSON.stringify(shown), [`salt_${salt}`]), false);
  await room.restart();
  assert.equal(saltOf(room), salt);
});

test('no error, event or log entry repeats a secret', async (t) => {
  const { room, secrets, setupCode, token, unused } = await busyRoom(t);
  const from = room.answers.length;
  const send = (path: string, body?: unknown, headers = {}) =>
    raw(room, {
      path,
      token,
      headers,
      ...(body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
  await send('/v1/join', { inviteCode: secrets[2] });
  await send('/v1/join', { inviteCode: [unused] });
  await send('/v1/join', { inviteCode: unused, [token]: 1 });
  await send('/v1/join', { [unused]: 1 });
  await send('/v1/room', { [setupCode]: 1 });
  await send('/v1/join', `{"inviteCode":"${unused}"`);
  await send('/v1/room', { setupCode, ownerName: token, settings: SETTINGS });
  await send(`/v1/${token}?code=${unused}`);
  await send(`/v1/members/${token}/revoke`, {});
  await send(`/v1/members/${token}.${unused}/revoke`, {});
  await send(`/v1/members?${token}=1`, { name: 'zoe', role: 'viewer' });
  await send('/v1/members', { name: 'zoe', role: token });
  for (const name of ['Version', 'Client', 'Session', 'Model']) {
    await send('/v1/members', { name: 'zoe', role: 'viewer' }, { [`Koala-${name}`]: token });
  }
  await send('/v1/health', undefined, { Host: `${token}.example` });
  const errors = room.answers.slice(from);
  assert.ok(errors.length >= 14);
  for (const { status, text } of errors) {
    if (status !== 200) assert.equal(holds(text, secrets), false, text);
  }
  // A secret in a header that events keep: refused in an id, and never kept from a model.
  for (const [index, code] of [token, unused, setupCode].entries()) {
    const body = { name: `max-${index}`, role: 'viewer' } as const;
    for (const header of ['Koala-Correlation', 'Koala-Causation']) {
      const answer = await call(room, 'POST /v1/members', {
        ...{ token, body, headers: { [header]: code } },
      });
      refused(answer, invalid(header, 'bad-format'), header);
      assert.equal(holds(answer.text, secrets), false, header);
    }
    ok(await call(room, 'POST /v1/members', { token, body, headers: { 'Koala-Model': code } }));
  }

  await until(() => room.log.length === room.answers.length, 'one entry for each answer');
  assert.equal(holds(JSON.stringify([events(room), room.log]), secrets), false);
  assert.equal(holds(readFileSync(`${room.file}-wal`), secrets), false);
});

// The log.

test('the log holds the method, the endpoint, the status and the time taken', async (t) => {
  const room = await newRoom(t);
  const { id, token } = room.owner;
  const logged = async (send: () => Promise<Answer>) => {
    await until(() => room.log.length === room.answers.length, 'an entry for each answer');
    const before = room.log.length;
    const { status } = await send();
    await until(() => room.log.length > before, 'an entry');
    const [entry, ...more] = room.log.slice(before);
    assert.deepEqual(more, []);
    assert.ok(entry);
    const { durationMs, ...rest } = entry;
    assert.ok(Number.isFinite(durationMs) && durationMs >= 0);
    assert.equal(rest.status, status);
    return rest;
  };
  const endpoint = 'POST /v1/members/{id}/invites';
  assert.deepEqual(await logged(() => call(room, endpoint, { token, id, body: {} })), {
    method: 'POST',
    endpoint,
    status: 200,
  });
  assert.deepEqual(await logged(() => probe(room, secret('kc'))), {
    method: 'GET',
    endpoint: 'GET /v1/goal',
    status: 401,
  });
  const path = '/v1/what?ever=1';
  assert.deepEqual(await logged(() => raw(room, { method: 'PUT', path, body: '{}' })), {
    method: 'PUT',
    endpoint: null,
    status: 404,
  });
  const headers = { Host: 'evil.example' };
  assert.deepEqual(await logged(() => raw(room, { method: 'GET', path: '/v1/goal', headers })), {
    method: 'GET',
    endpoint: 'GET /v1/goal',
    status: 400,
  });
  for (const entry of room.log) {
    assert.ok(entry.endpoint === null || entry.endpoint in ENDPOINTS);
  }
});

// Errors of our own.

/** The server says that it failed, and nothing about why. */
function failed(answer: Answer) {
  assert.equal(answer.status, 503);
  assert.ok('error' in answer.body && answer.body.error.code === 'roomUnreachable');
  const { params } = answer.body.error;
  assert.deepEqual(Object.keys(params).sort(), ['failMode', 'reason']);
  assert.equal(params.reason, 'server-error');
  // It may be that the room can't be read either.
  assert.ok(params.failMode === null || params.failMode === SETTINGS.failMode);
  assert.doesNotMatch(
    answer.text,
    new RegExp(`${CLOCK_ERROR}|sqlite|SQL|trigger|stack|\\.ts`, 'i'),
  );
}

test('an unexpected error is a 503 without details, and the server goes on', async (t) => {
  const running = await newServer(t);
  running.clock.broken = true;
  const early = await createRoom(running);
  failed(early);
  const params = { reason: 'server-error', failMode: null } as const;
  refused(early, { code: 'roomUnreachable', params });
  running.clock.broken = false;
  const { member, token } = ok(await createRoom(running));
  const room: Room = Object.assign(running, { owner: { id: member.id, token } });
  const { code } = await invited(room, 'ana');

  const before = dump(room.raw());
  room.clock.broken = true;
  failed(await join_(room, code));
  failed(await call(room, 'POST /v1/members', { token, body: { name: 'kim', role: 'viewer' } }));
  room.clock.broken = false;
  assert.deepEqual(dump(room.raw()), before);
  await until(() => room.log.length === room.answers.length, 'an entry for each answer');
  assert.doesNotMatch(JSON.stringify(room.log), new RegExp(CLOCK_ERROR));
  ok(await join_(room, code));
});

test('a request is written as a whole or not at all', async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  const ana = await joined(room, 'ana');
  const { id, code } = await invited(room, 'kim');
  const body = { name: 'zoe', role: 'viewer' } as const;
  const requests: [kind: string, send: () => Promise<Answer>][] = [
    ['member.joined', () => join_(room, code)],
    ['member.invited', () => call(room, 'POST /v1/members', { token, body })],
    ['member.invited', () => call(room, 'POST /v1/members/{id}/invites', { token, id, body: {} })],
    ['member.revoked', () => revoke(room, ana.id)],
  ];
  for (const [kind, send] of requests) {
    // Recording the event fails, before or after the other changes.
    room.raw().exec(`create trigger broken before insert on events
      when new.body like '%"${kind}"%' begin select raise(abort, '${CLOCK_ERROR}'); end`);
    const before = dump(room.raw());
    failed(await send());
    assert.deepEqual(dump(room.raw()), before, kind);
    room.raw().exec('drop trigger broken');
  }
  await works(room, ana.token);
  for (const [, send] of requests) assert.equal((await send()).status, 200);
  refused(await probe(room, ana.token), badToken('revoked'));
});

test('making the room is written as a whole or not at all', async (t) => {
  const running = await newServer(t);
  running.raw().exec(`create trigger broken before insert on events
    when new.body like '%"member.joined"%' begin select raise(abort, 'no'); end`);
  const before = dump(running.raw());
  const { setupCode } = running.server;
  failed(await createRoom(running));
  assert.deepEqual(dump(running.raw()), before);
  running.raw().exec('drop trigger broken');
  assert.equal(running.server.setupCode, setupCode, 'the setup code is not spent');
  ok(await createRoom(running));
});
