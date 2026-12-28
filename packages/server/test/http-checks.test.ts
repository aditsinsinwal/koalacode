/** KC-111. KC-114. Every endpoint of the contract behind the same checks, and the order of those checks. */
import assert from 'node:assert/strict';
import { StatementSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';

import {
  API_VERSION,
  checkEndpoint,
  ENDPOINTS,
  type Endpoint,
  LIMITS,
  type Principal,
  parseHeaders,
  ROLES,
  type Role,
} from '@koalacode/core';

import { EXAMPLES } from '../../core/test/api-examples.ts';
import { accept, denied, did, handOff, markRead, newTeam, nudge } from './decide-helpers.ts';
import { dump } from './helpers.ts';
import {
  type Answer,
  badToken,
  call,
  exchanged,
  failureOf,
  invalid,
  joined,
  NOT_JSON,
  newRoom,
  noEndpoint,
  notYet,
  ok,
  type Person,
  probe,
  type RawOptions,
  type Room,
  raw,
  refused,
  refusedAs,
  secret,
} from './http-helpers.ts';

const OPEN: Endpoint[] = ['GET /v1/health', 'POST /v1/room', 'POST /v1/join'];
/** The endpoints with a token that have an answer. The others are for later tasks. */
const ANSWERED: Endpoint[] = [
  'GET /v1/brief',
  'GET /v1/status',
  'POST /v1/sessions',
  'POST /v1/sessions/{id}/subagents',
  'POST /v1/sessions/{id}/end',
  'POST /v1/decide',
  'POST /v1/events',
  'GET /v1/events',
  'GET /v1/leases',
  'POST /v1/leases',
  'DELETE /v1/leases/{id}',
  'POST /v1/leases/{id}/break',
  'GET /v1/approvals',
  'GET /v1/approvals/{id}',
  'POST /v1/approvals',
  'POST /v1/approvals/{id}/decision',
  'GET /v1/goal',
  'PUT /v1/goal',
  'GET /v1/decisions',
  'POST /v1/decisions',
  'GET /v1/tasks',
  'GET /v1/tasks/{id}',
  'POST /v1/tasks',
  'PATCH /v1/tasks/{id}',
  'GET /v1/handoffs',
  'POST /v1/handoffs',
  'POST /v1/handoffs/{id}/accept',
  'GET /v1/nudges',
  'POST /v1/nudges',
  'POST /v1/nudges/read',
  'GET /v1/members',
  'POST /v1/members',
  'PATCH /v1/members/{id}',
  'POST /v1/members/{id}/invites',
  'POST /v1/members/{id}/revoke',
  'POST /v1/members/{id}/forget',
  'GET /v1/export',
  'GET /v1/settings',
  'PATCH /v1/settings',
  'POST /v1/dashboard/links',
];
const GUARDED = (Object.keys(ENDPOINTS) as Endpoint[]).filter((name) => !OPEN.includes(name));

/** Calls an endpoint with the contract's own example as the body. */
const example = (
  room: Room,
  endpoint: Endpoint,
  token?: string,
  session?: string,
  subagent?: string,
) =>
  call(room, endpoint, {
    body: EXAMPLES[endpoint].request as never,
    ...(token === undefined ? {} : { token }),
    headers: { 'Koala-Session': session, 'Koala-Subagent': subagent },
  });

function addSession(room: Room, sessionId: string, { id }: Person, ended = false): void {
  room.store().write((tx) => tx.addSession({ sessionId, client: 'codex', memberId: id, ended }));
}

async function changesNothing(room: Room, work: () => Promise<void>) {
  const before = dump(room.raw());
  await work();
  assert.deepEqual(dump(room.raw()), before);
}

test('the list of endpoints is the whole contract', () => {
  assert.equal(GUARDED.length, Object.keys(EXAMPLES).length - OPEN.length);
  assert.ok(GUARDED.length > 30);
});

test('every endpoint needs a token, except the open ones', async (t) => {
  const room = await newRoom(t);
  await changesNothing(room, async () => {
    for (const endpoint of GUARDED) {
      refused(await example(room, endpoint), badToken('missing'), endpoint);
      refused(await example(room, endpoint, secret('kc')), badToken('unknown'), endpoint);
    }
  });
});

/** What core says about this role, and otherwise that the endpoint is for a later task. */
async function checksRole(
  room: Room,
  person: Person,
  role: Role,
  session?: string,
  subagent?: string,
) {
  const agent: Principal = `agent:codex:${session}`;
  const inside: Principal = subagent ? `subagent:codex:${subagent}` : agent;
  const principal = session ? inside : (`human:${person.id}` as const);
  for (const endpoint of GUARDED) {
    const gate = checkEndpoint(endpoint, role, principal);
    if (gate.ok && ANSWERED.includes(endpoint)) continue;
    const answer = await example(room, endpoint, person.token, session, subagent);
    refused(answer, gate.ok ? notYet : failureOf(gate), `${endpoint} as ${role}`);
  }
}

for (const role of ROLES) {
  test(`every endpoint as a person, an agent and a sub-agent: ${role}`, async (t) => {
    const room = await newRoom(t);
    const person = await joined(room, 'ana', role);
    addSession(room, 's_ana', person);
    const subagent = { subagentId: 'a_ana', sessionId: 's_ana', parentSubagentId: null };
    room.store().write((tx) => tx.addSubagent(subagent));
    await changesNothing(room, async () => {
      await checksRole(room, person, role);
      await checksRole(room, person, role, 's_ana');
      await checksRole(room, person, role, 's_ana', 'a_ana');
    });
  });
}

/** Its body names the session (D-114). */
const START: Endpoint = 'POST /v1/sessions';
/** These answer a session that has ended. */
const LATE: Endpoint[] = ['POST /v1/events', 'POST /v1/sessions/{id}/end'];

for (const [reason, session, exceptions] of [
  ['unknown-session', 's_nobody', [START]],
  ['session-ended', 's_ended', [START, ...LATE]],
] as const) {
  test(`every endpoint refuses a session: ${reason}`, async (t) => {
    const room = await newRoom(t);
    addSession(room, 's_ended', room.owner, true);
    await changesNothing(room, async () => {
      for (const endpoint of GUARDED) {
        if (exceptions.some((name) => name === endpoint)) continue;
        const answer = await example(room, endpoint, room.owner.token, session);
        const failure = { code: 'principalUnresolved', params: { reason } } as const;
        // For `decide` this is a denial like any other (D-112, 4).
        if (endpoint === 'POST /v1/decide') denied(answer as Answer<typeof endpoint>, failure);
        else refused(answer, failure, endpoint);
      }
    });
  });
}

test('an actor that cannot be resolved is never taken for the person', async (t) => {
  const room = await newRoom(t);
  const ana = await joined(room, 'ana');
  addSession(room, 's_mine', room.owner);
  addSession(room, 's_ended', room.owner, true);
  addSession(room, 's_ana', ana);
  const store = room.store();
  store.write((tx) => {
    for (let level = 1; level <= 9; level += 1) {
      const parentSubagentId = level === 1 ? null : `a_${level - 1}`;
      tx.addSubagent({ subagentId: `a_${level}`, sessionId: 's_mine', parentSubagentId });
    }
  });
  const cases = [
    ['unknown-session', { 'Koala-Session': 's_ana' }],
    ['unknown-session', { 'Koala-Session': '__proto__' }],
    ['unknown-session', { 'Koala-Subagent': 'a_1' }],
    ['session-ended', { 'Koala-Session': 's_ended' }],
    ['unknown-subagent', { 'Koala-Session': 's_mine', 'Koala-Subagent': 'a_x' }],
    ['too-deep', { 'Koala-Session': 's_mine', 'Koala-Subagent': 'a_9' }],
  ] as const;
  const body = { name: 'kim', role: 'viewer' } as const;
  const { token } = room.owner;
  for (const [reason, headers] of cases) {
    const failure = { code: 'principalUnresolved', params: { reason } } as const;
    const hint = JSON.stringify(headers);
    refused(await probe(room, token, headers), failure, hint);
    refused(await call(room, 'POST /v1/members', { token, body, headers }), failure, hint);
  }
  const deepest = { 'Koala-Session': 's_mine', 'Koala-Subagent': 'a_8' };
  ok(await probe(room, token, deepest));
  refused(await call(room, 'POST /v1/members', { token, body, headers: deepest }), {
    code: 'roleDenied',
    params: { reason: 'person-only' },
  });
});

// Paths.

test('a path or method that is not in the contract is not found', async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  const targets = [
    'GET /',
    'GET /v1',
    'GET /v1/',
    'GET /v1/health/',
    'GET /V1/health',
    'GET /v2/health',
    'GET /v1/nothing',
    'GET /v1/constructor',
    'GET /__proto__',
    'GET //v1/health',
    'GET //evil.example/v1/health',
    'GET //[',
    'GET /v1/./health',
    'GET /v1/%68ealth',
    'POST /v1/health',
    'OPTIONS /v1/health',
    'OPTIONS /v1/members',
    'DELETE /v1/members/m_1',
    'GET /v1/members/{id}/invites',
    'POST /v1/members/m_1/invites/more',
    'POST /v1/members/m_1/n_1/revoke',
    'POST /v1/sessions/s_1',
    'TRACE /v1/health',
  ];
  for (const target of targets) {
    const [method = '', path = ''] = target.split(' ');
    refused(await raw(room, { method, path, token }), noEndpoint, target);
  }
  assert.equal((await raw(room, { method: 'HEAD', path: '/v1/health' })).status, 404);
});

test('an id that cannot be decoded is refused and not an error of the server', async (t) => {
  const room = await newRoom(t);
  for (const id of ['%', '%zz', '%ff', '%00', '%2F']) {
    const path = `/v1/members/${id}/revoke`;
    const answer = await raw(room, { path, token: room.owner.token, body: '{}' });
    assert.ok([400, 404].includes(answer.status), `${id}: ${answer.text}`);
  }
});

// Versions and the other headers.

const VERSIONS = [undefined, '', '1', '1.x', 'v1.0', '01.0', '0.9', '2.0', '1.999999'];

test('the version is checked everywhere but for health', async (t) => {
  const room = await newRoom(t);
  const { token } = room.owner;
  for (const version of VERSIONS) {
    const headers = { 'Koala-Version': version };
    const sent = { 'koala-version': version, 'koala-client': 'cli' };
    const expected = failureOf(parseHeaders(sent));
    assert.equal(expected.code, 'versionMismatch');
    for (const endpoint of ['POST /v1/room', 'POST /v1/join', 'GET /v1/goal'] as const) {
      const body = EXAMPLES[endpoint].request as never;
      refused(await call(room, endpoint, { token, body, headers }), expected, `${version}`);
    }
    assert.equal((await call(room, 'GET /v1/health', { headers })).status, 200);
  }
  for (const version of ['1.0', API_VERSION]) {
    ok(await probe(room, token, { 'Koala-Version': version }));
  }
});

test('the other headers are checked as core says', async (t) => {
  const room = await newRoom(t);
  const bad = [
    { 'Koala-Client': undefined },
    { 'Koala-Client': 'server' },
    { 'Koala-Client': 'netscape' },
    { 'Koala-Correlation': 'a b' },
    { 'Koala-Causation': 'x'.repeat(65) },
    { 'Koala-Session': '' },
    { 'Koala-Model': ' ' },
  ];
  const join = { inviteCode: secret('inv') };
  for (const headers of bad) {
    const lower = Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]);
    const sent = {
      'koala-version': API_VERSION,
      'koala-client': 'cli',
      ...Object.fromEntries(lower),
    };
    // `fetch` and Node both drop spaces around a value.
    if (sent['koala-model'] === ' ') sent['koala-model'] = '';
    const expected = failureOf(parseHeaders(sent));
    const hint = JSON.stringify(headers);
    refused(await probe(room, room.owner.token, headers), expected, hint);
    refused(await call(room, 'POST /v1/join', { body: join, headers }), expected, hint);
  }
});

/** Returns the transactions that began since it was last asked. */
function watchBegins(t: TestContext): () => string[] {
  const begins: string[] = [];
  const run = StatementSync.prototype.run;
  t.mock.method(
    StatementSync.prototype,
    'run',
    function (this: StatementSync, ...values: Parameters<typeof run>) {
      if (/^begin/.test(this.sourceSQL)) begins.push(this.sourceSQL);
      return run.apply(this, values);
    },
  );
  return () => begins.splice(0);
}
/** A write takes the lock before it checks, so nothing can change between its checks and its answer. */
const oneFor = (endpoint: Endpoint) => [endpoint.startsWith('GET ') ? 'begin' : 'begin immediate'];

test('the checks and the answer of every endpoint share one transaction', async (t) => {
  const room = await newRoom(t);
  const viewer = await joined(room, 'ana', 'viewer');
  const begun = watchBegins(t);
  // Some succeed. A check refuses others, or the handler does, because no item has this id.
  for (const endpoint of [...OPEN, ...ANSWERED]) {
    for (const token of [room.owner.token, viewer.token]) {
      await example(room, endpoint, token);
      assert.deepEqual(begun(), oneFor(endpoint), endpoint);
    }
  }
});

test('a write to an item that exists is one transaction too', async (t) => {
  const room = await newTeam(t);
  const { ana, owner } = room;
  const task = await did(room, owner, 'POST /v1/tasks', { body: { title: 'A task' } });
  const handoff = ok(await handOff(room, owner, ana));
  const note = ok(await nudge(room, owner, ana));
  const begun = watchBegins(t);
  await did(room, ana, 'PATCH /v1/tasks/{id}', { id: task.id, body: { state: 'done' } });
  assert.deepEqual(begun(), ['begin immediate']);
  ok(await accept(room, ana, handoff.id));
  assert.deepEqual(begun(), ['begin immediate']);
  await markRead(room, ana, [note.id]);
  assert.deepEqual(begun(), ['begin immediate']);
});

// The order. Each request is wrong in two ways, and the first check answers.

const TOO_LARGE = 'x'.repeat(LIMITS.bodyBytes + 1);
const EVIL = { Host: 'evil.example' };
const OLD = { 'Koala-Version': '0.9' };
const ORIGIN = { Origin: 'http://evil.example' };
const NO_CLIENT = { 'Koala-Client': undefined };
const NO_SESSION = { 'Koala-Session': 's_nobody' };

const versionMismatch = failureOf(parseHeaders({ 'koala-version': '0.9' }));
const badHost = invalid(null, 'not-allowed');
const tooLarge = invalid(null, 'too-large');
const notJson = invalid(null, NOT_JSON);
const noSession = {
  code: 'principalUnresolved',
  params: { reason: 'unknown-session' },
} as const;

const members = { path: '/v1/members', body: '{"name":"kim","role":"viewer"}' };
const ORDER: [string, RawOptions, ReturnType<typeof invalid>][] = [
  ['endpoint, then version', { path: '/v1/x', headers: OLD }, noEndpoint],
  ['endpoint, then Host', { path: '/v1/x', headers: EVIL }, noEndpoint],
  ['endpoint, then body', { path: '/v1/x', body: '{' }, noEndpoint],
  ['Host, then version', { ...members, headers: { ...OLD, ...EVIL } }, badHost],
  ['Origin, then version', { ...members, headers: { ...OLD, ...ORIGIN } }, badHost],
  ['version, then token', { ...members, headers: OLD }, versionMismatch],
  ['Host, then size', { path: '/v1/members', body: TOO_LARGE, headers: EVIL }, badHost],
  ['Origin, then JSON', { path: '/v1/members', body: '{', headers: ORIGIN }, badHost],
  ['Host, then token', { ...members, headers: EVIL }, badHost],
  ['size, then JSON and token', { path: '/v1/members', body: TOO_LARGE }, tooLarge],
  [
    'size, then type',
    { path: '/v1/members', body: TOO_LARGE, headers: { 'Content-Type': 'text/plain' } },
    tooLarge,
  ],
  ['JSON, then token', { path: '/v1/members', body: '{' }, notJson],
  ['token, then headers', { ...members, headers: NO_CLIENT }, badToken('missing')],
  ['token, then actor', { ...members, headers: NO_SESSION }, badToken('missing')],
  ['token, then content', { path: '/v1/members', body: '{}' }, badToken('missing')],
  ['token, then id', { path: '/v1/members/a.b/revoke', body: '{}' }, badToken('missing')],
];
test('the first check that fails answers, before there is a member', async (t) => {
  const room = await newRoom(t);
  for (const [name, options, expected] of ORDER) refused(await raw(room, options), expected, name);
  const typed = { ...members, headers: { 'Content-Type': 'text/plain' } };
  refusedAs(await raw(room, typed), 'invalidInput', 'type, then token');
});

test('the first check that fails answers, for a member', async (t) => {
  const room = await newRoom(t);
  const viewer = await joined(room, 'ana', 'viewer');
  const { token } = viewer;
  const role = failureOf(checkEndpoint('POST /v1/members', 'viewer', `human:${viewer.id}`));
  const noClient = invalid('Koala-Client', 'missing');
  const order: [string, RawOptions, Parameters<typeof refused>[1]][] = [
    ['headers, then actor', { ...members, headers: { ...NO_CLIENT, ...NO_SESSION } }, noClient],
    ['headers, then role', { ...members, headers: NO_CLIENT }, noClient],
    ['actor, then role', { ...members, headers: NO_SESSION }, noSession],
    ['role, then content', { path: '/v1/members', body: '{}' }, role],
    ['role, then query', { ...members, path: '/v1/members?a=1' }, role],
    ['role, then id', { path: '/v1/members/a.b/revoke', body: '{}' }, role],
    ['role, then item', { path: '/v1/members/m_nobody/revoke', body: '{}' }, role],
  ];
  for (const [name, options, expected] of order) {
    refused(await raw(room, { ...options, token }), expected, name);
  }
  // With exhausted ticks.
  room.ticks.frozen = true;
  for (let sent = 0; sent < 100; sent += 1) await probe(room, token);
  const limited = async (options: RawOptions, name: string) =>
    refusedAs(await raw(room, { ...options, token }), 'rateLimited', name);
  await limited({ ...members, headers: NO_CLIENT }, 'limit, then headers');
  await limited({ ...members, headers: NO_SESSION }, 'limit, then actor');
  await limited(members, 'limit, then role');
  refused(await raw(room, { path: '/v1/members', body: '{', token }), notJson, 'JSON, then limit');
});

test('a request without a Host is refused like one with a wrong Host', async (t) => {
  const room = await newRoom(t);
  const send = (version: string, ...headers: string[]) =>
    exchanged(
      room,
      [`GET /v1/health HTTP/${version}`, ...headers, 'Connection: close', '', ''].join('\r\n'),
    );
  assert.equal((await send('1.1', `Host: 127.0.0.1:${room.port}`)).status, 200);
  refused(await send('1.1'), badHost, 'HTTP/1.1');
  refused(await send('1.0'), badHost, 'HTTP/1.0');
  refused(await send('1.1', 'Host:'), badHost, 'empty');
});
