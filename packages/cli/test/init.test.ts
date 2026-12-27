/**
 * KC-230. Owner setup and single-use invitations.
 *
 * Purity: I/O. A temporary repository, fake keychain tools and loopback only.
 * Reads: synthetic fixtures and the files the command wrote in the sandbox.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, beforeEach, test } from 'node:test';
import { SUGGESTED_SETTINGS } from '@koalacode/core';
import { EXAMPLES } from '../../core/test/api-examples.ts';
import { run } from '../src/cli.ts';
import { loadConnection } from '../src/config/index.ts';
import { type Sandbox, sandbox, TOKEN } from './sandbox.ts';

const setupCode = 'setup_example';
const room = { id: 'r_demo', name: 'demo' };
const owner = { id: 'm_alex', name: 'alex', role: 'owner' };
const seen: { endpoint: string; auth: string | undefined; body: unknown }[] = [];
const server = createServer(async (req, res) => {
  let text = '';
  req.setEncoding('utf8');
  for await (const part of req) text += part;
  const body = JSON.parse(text) as { name: string; role: string };
  seen.push({ endpoint: `${req.method} ${req.url}`, auth: req.headers.authorization, body });
  const example = EXAMPLES['POST /v1/members'].response;
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify(
      req.url === '/v1/room'
        ? { room, member: owner, token: TOKEN, expiresAt: null }
        : {
            member: { ...example.member, ...body, id: `m_${body.name}` },
            invite: { ...example.invite, code: `inv_${body.name}` },
          },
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
  box = sandbox(['security', 'secret-tool']);
  seen.length = 0;
});
afterEach(() => box.remove());

async function init(flags: Record<string, string>, replies?: string[], json = false) {
  let stdout = '';
  let stderr = '';
  const questions: string[] = [];
  const argv = ['init', ...Object.entries(flags).flat()];
  if (json) argv.push('--json');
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
  assert.deepEqual(box.calls(), []);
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
  assert.deepEqual(seen, []);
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
  assert.deepEqual(seen, []);
});

test('invalid or incomplete choices cannot consume the setup code', async () => {
  for (const value of ['', '7,', ',90', '0,30', '1.2,30', '7,3651', '7,30,90']) {
    const result = await init({ ...required, '--retention': value });
    assert.equal(result.exit, 2, value);
  }
  for (const value of ['sam:viewer,sam:operator', 'alex:viewer', 'sam:admin', 'sam']) {
    const result = await init({ ...required, '--members': value });
    assert.equal(result.exit, 2, value);
  }
  assert.deepEqual(seen, []);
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
  assert.deepEqual(seen, [
    {
      endpoint: 'POST /v1/room',
      auth: undefined,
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
      auth: `Bearer ${TOKEN}`,
      body,
    })),
  ]);
  for (const name of ['sam', 'pat'])
    assert.equal(result.stdout.split(`${url}/join#inv_${name}`).length, 2);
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
  const output = JSON.parse(result.stdout) as { invites: { name: string; link: string }[] };
  assert.deepEqual(
    output.invites.map(({ name, link }) => [name, link]),
    [
      ['sam', `${base}/join#inv_sam`],
      ['pat', `${base}/join#inv_pat`],
    ],
  );
});
