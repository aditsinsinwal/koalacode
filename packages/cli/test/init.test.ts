/**
 * KC-230. Owner setup and single-use invitations.
 *
 * Purity: I/O. A temporary repository, fake keychain tools and loopback only.
 * Reads: synthetic fixtures and the files the command wrote in the sandbox.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { type AddressInfo, Socket } from 'node:net';
import { join } from 'node:path';
import { after, afterEach, beforeEach, test } from 'node:test';
import { SUGGESTED_SETTINGS } from '@koalacode/core';
import { EXAMPLES } from '../../core/test/api-examples.ts';
import { startServer } from '../../server/src/index.ts';
import { run } from '../src/cli.ts';
import { loadConnection, prepareConnection, saveConnection } from '../src/config/index.ts';
import { type Sandbox, sandbox, TOKEN } from './sandbox.ts';

const setupCode = 'example-answer';
const room = { id: 'r_demo', name: 'demo' };
const owner = { id: 'm_alex', name: 'alex', role: 'owner' };
const seen: { endpoint: string; auth: string | undefined; body: unknown }[] = [];
const correlations: unknown[] = [];
const example = EXAMPLES['POST /v1/members'].response;
const member = (name: string, role: string) => ({ ...example.member, name, role, id: `m_${name}` });
const invite = (name: string) => ({ ...example.invite, code: `sample-${name}` });
let onCreate: (() => void) | undefined;
let failure: 'lost' | 'echo' | 'second' | 'committed' | undefined;
let malformed: unknown;
let creation = { room, member: owner, token: TOKEN, expiresAt: null };
let prior: 'active' | 'different' | 'unsupported' | undefined;
const server = createServer(async (req, res) => {
  let text = '';
  req.setEncoding('utf8');
  for await (const part of req) text += part;
  const body = JSON.parse(text || '{}') as { name: string; role: string };
  const endpoint = `${req.method} ${req.url}`;
  seen.push({ endpoint, auth: req.headers.authorization, body });
  correlations.push(req.headers['koala-correlation']);
  res.setHeader('Content-Type', 'application/json');
  if (endpoint === 'POST /v1/room') {
    onCreate?.();
    if (failure === 'lost') return res.destroy();
    if (failure === 'echo') {
      res.statusCode = 401;
      res.end(
        JSON.stringify({
          error: {
            code: 'tokenInvalid',
            params: { reason: 'setup-invalid', echo: setupCode },
            message: setupCode,
            next: setupCode,
          },
        }),
      );
      return;
    }
    if (seen.length > 3) {
      res.statusCode = 400;
      res.end(
        JSON.stringify({ error: { code: 'invalidInput', params: { problem: 'room-exists' } } }),
      );
      return;
    }
    res.end(JSON.stringify(creation));
    return;
  }
  if (endpoint === 'GET /v1/members') {
    if (prior === 'unsupported') {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: { code: 'notFound' } }));
      return;
    }
    const items = [member('sam', 'contributor')];
    if (prior)
      items.push({
        ...member('pat', prior === 'different' ? 'viewer' : 'operator'),
        state: prior === 'active' ? 'active' : 'invited',
      });
    if (failure === 'committed') items.push(member('pat', 'operator'));
    res.end(JSON.stringify({ items }));
    return;
  }
  if (endpoint === 'POST /v1/members/m_pat/invites') {
    res.end(JSON.stringify(invite('pat')));
    return;
  }
  if (seen.length > 3 && (failure === 'committed' || prior)) {
    res.statusCode = 400;
    res.end(
      JSON.stringify({
        error: { code: 'invalidInput', params: { field: 'name', problem: 'name-taken' } },
      }),
    );
    return;
  }
  if (seen.length === 3 && (failure === 'second' || failure === 'committed')) return res.destroy();
  res.end(
    JSON.stringify(
      malformed ?? { member: member(body.name, body.role), invite: invite(body.name) },
    ),
  );
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
after(() => {
  server.closeAllConnections();
  server.close();
});
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const required = {
  '--server': url,
  '--setup-code': setupCode,
  '--name': room.name,
  '--owner': owner.name,
  '--members': 'sam:contributor,pat:operator',
  '--retention': '7,30',
};
let box: Sandbox;
beforeEach(() => {
  box = sandbox();
  correlations.length = 0;
  failure = undefined;
  creation = { room, member: owner, token: TOKEN, expiresAt: null };
  prior = undefined;
  malformed = undefined;
  onCreate = undefined;
  seen.length = 0;
});
afterEach(() => box.remove());

function init(flags: Record<string, string>, replies?: string[], json = false) {
  return command(['init', ...Object.entries(flags).flat(), ...(json ? ['--json'] : [])], replies);
}

async function command(argv: string[], replies?: string[]) {
  let stdout = '';
  let stderr = '';
  const questions: string[] = [];

  const exit = await run(argv, {
    cwd: box.repo,
    env: box.env,
    stdout: (line) => {
      stdout += line;
    },
    stderr: (line) => {
      stderr += line;
    },
    ask: replies
      ? async (question) => {
          questions.push(question);
          return replies.shift() ?? null;
        }
      : null,
  });

  for (const secret of [TOKEN, setupCode]) assert.ok(!(stdout + stderr).includes(secret));
  return { stdout, stderr, questions, exit };
}

test('scripts must supply every required answer, including --retention, before setup', async () => {
  for (const missing of Object.keys(required)) {
    const flags: Record<string, string> = { ...required };
    delete flags[missing];
    const result = await init(flags);
    assert.equal(result.exit, 2, missing);
    assert.ok(result.stderr.includes(missing), result.stderr);
  }
  assert.ok(seen.slice(1).every(({ auth }) => auth === `Bearer ${TOKEN}`));
  assert.deepEqual(
    seen.map(({ endpoint, auth, body }) => ({ endpoint, authenticated: auth !== undefined, body })),
    [],
  );
});

test('neither retention question can be accepted by pressing Enter', async () => {
  const flags: Record<string, string> = { ...required };
  delete flags['--retention'];
  for (const answers of [
    ['', '30'],
    ['7', ''],
  ]) {
    const result = await init(flags, [...answers, '', '', '', '']);
    assert.equal(result.exit, 2);
    assert.match(result.stderr, /retention/i);
  }
  assert.ok(seen.slice(1).every(({ auth }) => auth === `Bearer ${TOKEN}`));
  assert.deepEqual(
    seen.map(({ endpoint, auth, body }) => ({ endpoint, authenticated: auth !== undefined, body })),
    [],
  );
});

for (const value of ['', '  , ,  ']) {
  test(`owner-only setup accepts --members ${JSON.stringify(value)}`, async () => {
    const json = value !== '';
    const result = await init({ ...required, '--members': value }, undefined, json);
    assert.equal(result.exit, 0, result.stderr);
    assert.deepEqual(
      seen.map(({ endpoint }) => endpoint),
      ['POST /v1/room'],
    );
    const saved = loadConnection(box.repo, { env: box.env, platform: process.platform });
    assert.ok(saved.ok && saved.value.member.id === owner.id);
    assert.match(result.stdout, /just the owner/);
    assert.doesNotMatch(result.stdout, /join#/);
    if (json) assert.deepEqual(JSON.parse(result.stdout).invites, []);
    const resume = await command(['init', '--resume', '--members', value]);
    assert.equal(resume.exit, 2);
    assert.match(resume.stderr, /Each entry in --members/);
    assert.equal(seen.length, 1);
  });
}

test('invalid or incomplete choices cannot consume the setup code', async () => {
  for (const value of ['', '7,', ',90', '0,30', '1.2,30', '7,3651', '7,30,90']) {
    const result = await init({ ...required, '--retention': value });
    assert.equal(result.exit, 2, value);
  }
  for (const value of [
    'sam:viewer,sam:operator',
    'alex:viewer',
    'sam:admin',
    'sam',
    'sam:viewer,',
  ]) {
    const result = await init({ ...required, '--members': value });
    assert.equal(result.exit, 2, value);
  }
  assert.ok(seen.slice(1).every(({ auth }) => auth === `Bearer ${TOKEN}`));
  assert.deepEqual(
    seen.map(({ endpoint, auth, body }) => ({ endpoint, authenticated: auth !== undefined, body })),
    [],
  );
});

test('the wizard offers both choices independently, suggests open-reads and prints usable links', async () => {
  const result = await init({}, [
    url,
    setupCode,
    room.name,
    owner.name,
    required['--members'],
    '42',
    'until-deleted',
    '',
    '',
    '',
    '',
  ]);
  assert.equal(result.exit, 0, result.stderr);
  for (const [index, label] of [
    [5, /events/i],
    [6, /content/i],
  ] as const) {
    const question = result.questions[index] ?? '';
    assert.match(question, label);
    assert.match(question, /7.*30.*90.*180.*365/s);
    assert.match(question, /keep until I delete it/i);
    assert.doesNotMatch(question, /default|\[\d+\]|\[until-deleted\]/i);
  }
  assert.match(result.questions[7] ?? '', /open-reads/);
  assert.ok(seen.slice(1).every(({ auth }) => auth === `Bearer ${TOKEN}`));
  assert.deepEqual(
    seen.map(({ endpoint, auth, body }) => ({ endpoint, authenticated: auth !== undefined, body })),
    [
      {
        endpoint: 'POST /v1/room',
        authenticated: false,
        body: {
          setupCode,
          ownerName: owner.name,
          settings: {
            ...SUGGESTED_SETTINGS,
            roomName: room.name,
            retention: { events: { keep: 'days', days: 42 }, content: { keep: 'until-deleted' } },
          },
        },
      },
      ...[
        { name: 'sam', role: 'contributor' },
        { name: 'pat', role: 'operator' },
      ].map((body) => ({
        endpoint: 'POST /v1/members',
        authenticated: true,
        body,
      })),
    ],
  );
  for (const name of ['sam', 'pat'])
    assert.equal(result.stdout.split(`${url}/join#sample-${name}`).length, 2);
  assert.match(result.stdout, /file only you can read/);
  assert.match(result.stdout, /once/i);
  assert.match(result.stdout, /72 hours/i);
  assert.match(result.stdout, /only on this computer/i);
  assert.ok(correlations[0]);
  assert.equal(new Set(correlations).size, 1);
  const store = prepareConnection(box.repo, system());
  assert.ok(store.ok);
  assert.equal(statSync(store.value.tokenFile).mode & 0o777, 0o600);
  const saved = loadConnection(box.repo, { env: box.env, platform: process.platform });
  assert.ok(saved.ok && saved.value.token === TOKEN && saved.value.tokenStore === 'file');
});

test('JSON scripts can override suggestions and publish private HTTPS invite links', async () => {
  const base = 'https://room.example';
  const result = await init(
    {
      ...required,
      '--network': base,
      '--fail-mode': 'closed',
      '--protected-paths': 'ci/**,private/**',
      '--approval-policy': 'suggested',
    },
    undefined,
    true,
  );
  assert.equal(result.exit, 0, result.stdout);
  assert.deepEqual(seen[0]?.body, {
    setupCode,
    ownerName: owner.name,
    settings: {
      ...SUGGESTED_SETTINGS,
      roomName: room.name,
      failMode: 'closed',
      protectedPaths: ['ci/**', 'private/**'],
      retention: { events: { keep: 'days', days: 7 }, content: { keep: 'days', days: 30 } },
    },
  });
  const output = JSON.parse(result.stdout) as Output;
  assert.equal(JSON.parse(result.stdout).tokenStore, 'file');
  assert.match(output.notice, /once/i);
  assert.match(output.notice, /72 hours/i);
  assert.doesNotMatch(output.notice, /only on this computer/i);
  assert.deepEqual(
    output.invites.map(({ name, link }) => [name, link]),
    [
      ['sam', `${base}/join#sample-sam`],
      ['pat', `${base}/join#sample-pat`],
    ],
  );
});

interface Output {
  invites: { name: string; link: string }[];
  notice: string;
  remaining: string[];
  next: string;
  message: string;
}

const system = () => ({ env: box.env, platform: process.platform });

test('owner sign-in uses the koalacode entry in the available fake keychain', async () => {
  box.remove();
  box = sandbox(['security', 'secret-tool']);
  const result = await init(required);
  assert.equal(result.exit, 0);
  const saved = loadConnection(box.repo, system());
  assert.ok(saved.ok && saved.value.token === TOKEN && saved.value.tokenStore !== 'file');
  assert.match(result.stdout, /keychain/);
  assert.notEqual((await init(required)).exit, 0);
  assert.equal(seen.length, 3);
  assert.ok(box.calls().length > 0);
  assert.ok(
    box.calls().every(({ args, stdin }) => [...args, stdin].join(' ').includes('koalacode')),
  );
  assert.ok(box.written().every(({ text }) => !text.includes(TOKEN)));
});

test('off-loopback setup is rejected before sending anything', async (t) => {
  const connect = t.mock.method(Socket.prototype, 'connect');
  for (const host of ['room.example', '127.0.0.1.example']) {
    const result = await init({ ...required, '--server': `https://${host}` });
    assert.equal(result.exit, 2);
    assert.match(result.stderr, /loopback|--server/i);
  }
  assert.equal(connect.mock.callCount(), 0);
});

test('an agent cannot set up the room', async () => {
  box.env['CLAUDE_CODE_SESSION_ID'] = 'synthetic-session';
  const result = await init(required, undefined, true);
  assert.equal(JSON.parse(result.stdout).params.reason, 'person-only');
  assert.notEqual(result.exit, 0);
  assert.equal(seen.length, 0);
});

test('existing owner sign-in cannot be overwritten', async () => {
  assert.equal((await init(required)).exit, 0);
  const before = box.written();
  const result = await init({ ...required, '--name': 'different' });
  assert.notEqual(result.exit, 0);
  assert.match(result.stderr, /already|existing/i);
  assert.equal(seen.length, 3);
  assert.ok(JSON.stringify(before) === JSON.stringify(box.written()));
});

test('unusable config directory stops setup before a request', async () => {
  writeFileSync(box.env['XDG_CONFIG_HOME'] ?? '', 'occupied');
  assert.notEqual((await init(required)).exit, 0);
  assert.equal(seen.length, 0);
});

test('a room name with a zero-width joiner fails before creation', async () => {
  const result = await init({ ...required, '--name': 'team 👩\u200d💻' });
  assert.equal(result.exit, 2);
  assert.equal(seen.length, 0);
});

function recovery(text: string) {
  assert.match(text, /room (?:already )?(?:exists|may exist|was created|may have been created)/i);
  assert.match(text, /owner sign-in/i);
  assert.match(text, /fresh|empty|new store/i);
  assert.match(text, /koala init/i);
}

test('failed token save after creation explains how to recover', async () => {
  const store = prepareConnection(box.repo, system());
  assert.ok(store.ok);
  onCreate = () => mkdirSync(store.value.tokenFile);
  const result = await init(required);
  assert.notEqual(result.exit, 0);
  assert.equal(seen.length, 1);
  recovery(result.stderr);
});

test('lost creation reply warns that the room may exist without sign-in', async () => {
  failure = 'lost';
  const result = await init(required);
  assert.notEqual(result.exit, 0);
  assert.equal(seen.length, 1);
  recovery(result.stderr);
  assert.deepEqual(box.written(), []);
});

test('an echoed setup answer stays hidden in JSON and text errors', async () => {
  failure = 'echo';
  for (const json of [false, true]) {
    const result = await init(required, undefined, json);
    assert.notEqual(result.exit, 0);
    assert.ok(json ? JSON.parse(result.stdout).code : result.stderr);
  }
  assert.equal(seen.length, 2);
});

test('uninstall removes an orphan token file without a room record', async () => {
  assert.equal((await init(required)).exit, 0);
  const store = prepareConnection(box.repo, system());
  assert.ok(store.ok);
  unlinkSync(store.value.recordFile);
  assert.ok(existsSync(store.value.tokenFile));
  assert.equal((await command(['uninstall', '--yes'])).exit, 0);
  assert.ok(!existsSync(store.value.tokenFile));
});

test('help recommends the prompt because other programs can see flags', async () => {
  const { stdout } = await command(['init', '--help']);
  assert.match(stdout, /--setup-code.*prompt/i);
  assert.match(stdout, /other (?:programs|processes)/i);
});

for (const json of [false, true]) {
  test(`dropped second invite retains the first link and supports resume in ${json ? 'JSON' : 'text'}`, async () => {
    failure = json ? 'committed' : 'second';
    const result = await init(required, undefined, json);
    assert.notEqual(result.exit, 0);
    assert.equal(seen.length, 3);
    const first = `${url}/join#sample-sam`;
    let next = result.stderr;
    if (json) {
      const output = JSON.parse(result.stdout) as Output;
      assert.deepEqual(
        output.invites.map(({ name, link }) => [name, link]),
        [['sam', first]],
      );
      assert.deepEqual(output.remaining, ['pat']);
      assert.match(output.message, /room/i);
      next = output.next;
    } else {
      assert.equal(result.stdout.split(first).length, 2);
      assert.match(result.stderr, /room/i);
      assert.doesNotMatch(result.stderr, /\/join#/);
    }
    assert.match(next, /koala init --resume --members pat:operator/);
    const resumed = await command(['init', '--resume', '--members', 'pat:operator']);
    assert.equal(resumed.exit, 0, resumed.stderr);
    assert.equal(resumed.stdout.split(`${url}/join#sample-pat`).length, 2);
    assert.deepEqual(
      seen.slice(3).map(({ endpoint }) => endpoint),
      json
        ? ['POST /v1/members', 'GET /v1/members', 'POST /v1/members/m_pat/invites']
        : ['POST /v1/members'],
    );
    assert.ok(seen.slice(3).every(({ auth }) => auth === `Bearer ${TOKEN}`));
    assert.ok(correlations[3] && correlations[3] !== correlations[0]);
    assert.equal(new Set(correlations.slice(3)).size, 1);
  });
}

for (const [reason, reply] of Object.entries({
  name: { member: member('pat', 'contributor'), invite: invite('sam') },
  role: { member: member('sam', 'viewer'), invite: invite('sam') },
  missing: { invite: { expiresAt: example.invite.expiresAt } },
  invalid: { invite: { ...invite('sam'), code: 'not a link' } },
  expiry: { invite: { ...invite('sam'), expiresAt: 'invalid' } },
  echoed: { invite: { ...invite('sam'), code: setupCode } },
  embedded: { invite: { ...invite('sam'), code: `prefix${TOKEN}-.suffix` } },
  token: { invite: { ...invite('sam'), code: TOKEN } },
})) {
  test(`malformed invite reports existing room and omits unsafe links (${reason})`, async () => {
    malformed = { member: member('sam', 'contributor'), ...reply };
    const result = await init(required);
    assert.notEqual(result.exit, 0);
    assert.match(result.stderr, /room (?:already )?(?:exists|was created)/i);
    assert.doesNotMatch(result.stdout + result.stderr, /\/join#/);
    assert.equal(seen.length, 2);
  });
}

const resume = ['init', '--resume', '--members', 'pat:operator'];

test('resume after a dropped invitation lets the member join the real room', async (t) => {
  const server = await startServer({ file: join(box.root, 'room.db') });
  assert.ok(server.ok);
  const running = server.value;
  t.after(() => running.close());
  assert.ok(running.setupCode);
  // In front of the room: it drops the second invitation before the room sees it.
  let count = 0;
  const front = createServer((request, response) => {
    if (String(request.url).endsWith('/v1/members') && ++count === 2) {
      request.socket.destroy();
      return;
    }
    const target = new URL(String(request.url), running.url);
    const headers = { ...request.headers, host: target.host };
    request.pipe(
      httpRequest(target, { method: request.method, headers }, (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      }),
    );
  });
  front.listen(0, '127.0.0.1');
  await once(front, 'listening');
  t.after(() => {
    front.closeAllConnections();
    front.close();
  });
  const result = await init({
    ...required,
    '--server': `http://127.0.0.1:${(front.address() as AddressInfo).port}`,
    '--setup-code': running.setupCode,
  });
  assert.notEqual(result.exit, 0);
  assert.match(result.stderr, /--resume/);
  const resumed = await command([...resume, '--json']);
  assert.equal(resumed.exit, 0, resumed.stdout);
  const link = (JSON.parse(resumed.stdout) as Output).invites[0]?.link;
  assert.ok(link);
  const original = box;
  box = sandbox();
  try {
    const joined = await command(['join', link, '--yes']);
    assert.equal(joined.exit, 0, joined.stderr);
    assert.match(joined.stdout, /pat/);
  } finally {
    box.remove();
    box = original;
  }
});

for (const scenario of ['active', 'different', 'unsupported'] as const) {
  test(`resume refuses renewal for ${scenario} membership or listing`, async () => {
    assert.equal((await init(required)).exit, 0);
    prior = scenario;
    const result = await command(resume);
    assert.notEqual(result.exit, 0);
    assert.deepEqual(
      seen.slice(3).map((item) => item.endpoint),
      ['POST /v1/members', 'GET /v1/members'],
    );
    if (scenario === 'unsupported') {
      assert.match(result.stderr, /cannot renew/);
      assert.doesNotMatch(result.stderr, /--resume/);
    } else assert.match(result.stderr, /role and membership/);
  });
}

test('resume rejects extra setup flags', async () => {
  assert.equal((await init(required)).exit, 0);
  const result = await command([...resume, '--name', 'other']);
  assert.match(result.stderr, /only --members/);
  assert.equal(seen.length, 3);
});

test('resume refuses a saved remote connection before making a request', async (t) => {
  assert.ok(
    saveConnection(
      box.repo,
      { room, member: owner, token: TOKEN, expiresAt: null, serverUrl: 'https://remote.example' },
      system(),
    ).ok,
  );
  const connect = t.mock.method(Socket.prototype, 'connect');
  assert.match((await command(resume)).stderr, /local owner/);
  assert.equal(connect.mock.callCount(), 0);
});

test('network requires HTTPS even for a local invite address', async () => {
  const result = await init({ ...required, '--network': url });
  assert.match(result.stderr, /HTTPS/);
  assert.equal(seen.length, 0);
});

for (const field of ['room', 'owner', 'role']) {
  test(`creation rejects a mismatched ${field}`, async () => {
    if (field === 'room') creation.room = { ...room, name: 'other' };
    else
      creation.member = {
        ...owner,
        ...(field === 'role' ? { role: 'viewer' } : { name: 'other' }),
      };
    assert.match((await init(required)).stderr, /fresh store/);
    assert.equal(seen.length, 1);
    assert.equal(loadConnection(box.repo, system()).ok, false);
  });
}

test('orphaned keychain sign-in can be removed after interrupted setup', async () => {
  box.remove();
  box = sandbox(['security', 'secret-tool']);
  assert.equal((await init(required)).exit, 0);
  const store = prepareConnection(box.repo, system());
  assert.ok(store.ok);
  unlinkSync(store.value.recordFile);
  assert.match((await init(required)).stderr, /fresh store/);
  assert.equal((await command(['uninstall', '--yes'])).exit, 0);
  assert.ok(
    box.calls().some(({ args }) => ['clear', 'delete-generic-password'].includes(args[0] ?? '')),
  );
});
