/**
 * KC-265. `koala dashboard` prints a one-time sign-in link, and only that link holds its code.
 *
 * Purity: I/O. A temporary repository, the stub server and loopback only.
 * Reads: synthetic fixtures and the files the command wrote in the sandbox. All data is made up.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, beforeEach, test } from 'node:test';
import { describeFailure } from '@koalacode/core';
import { EXAMPLES } from '../../core/test/api-examples.ts';
import { run } from '../src/cli.ts';
import { saveConnection } from '../src/config/index.ts';
import { DASHBOARD_NOTICE } from '../src/dashboard.ts';
import { sandbox, TOKEN } from './sandbox.ts';
import { startStub } from './stub-server.ts';

const stub = await startStub();
const box = sandbox();
after(() => {
  stub.close();
  box.remove();
});

/** Made up, with the length the server gives a code. */
const CODE = `dash_${'sample'.repeat(7)}x`;
const EXPIRES = '2027-03-04T09:05:00.000Z';
const room = { id: 'r_1', name: 'Harbour app' };
const member = { id: 'm_sam', name: 'sam', role: 'viewer' };

function connect(serverUrl: string) {
  const saved = saveConnection(
    box.repo,
    { serverUrl, token: TOKEN, room, member, expiresAt: null },
    { platform: 'linux', env: box.env },
  );
  assert.ok(saved.ok);
}

beforeEach(() => {
  stub.seen.length = 0;
  stub.replies.clear();
  stub.replies.set('POST /v1/dashboard/links', { body: { code: CODE, expiresAt: EXPIRES } });
  connect(`${stub.url}/`);
});

async function koala(args: string[], env: NodeJS.ProcessEnv = box.env) {
  let stdout = '';
  let stderr = '';
  const exit = await run(args, {
    cwd: box.repo,
    env,
    ask: null,
    timeoutMs: 2000,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { exit, stdout, stderr };
}

/** Output that is not JSON fails as an assertion, as a broken `--json` should. */
function parsed(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return assert.fail(`not JSON: ${text}`);
  }
}

const linksSent = () => stub.seen.filter((seen) => seen.endpoint === 'POST /v1/dashboard/links');

test('prints the exact link once, with the notice, and asks for it with version 1.3', async () => {
  const result = await koala(['dashboard']);
  assert.equal(result.exit, 0, result.stderr);
  const link = `${stub.url}/dashboard/sign-in?code=${CODE}`;
  assert.equal(result.stdout, `${link}\n${DASHBOARD_NOTICE}\n`);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout.split(CODE).length, 2, 'the code is printed once');
  for (const words of ['works once', '5 minutes', 'as you', 'Do not share'])
    assert.ok(DASHBOARD_NOTICE.includes(words), words);

  const [sent] = linksSent();
  assert.equal(linksSent().length, 1);
  assert.equal(sent?.path, '/v1/dashboard/links');
  assert.equal(sent?.headers['koala-version'], '1.3');
  assert.equal(sent?.headers['koala-client'], 'cli');
  assert.equal(sent?.headers['authorization'], `Bearer ${TOKEN}`);
  assert.equal(sent?.headers['koala-session'], undefined);
  assert.deepEqual(sent?.body, {});
});

test('every other request still sends version 1.0', async () => {
  assert.equal((await koala(['dashboard'])).exit, 0);
  const status = await koala(['status', '--json']);
  assert.equal(status.exit, 0, status.stdout);
  const others = stub.seen.filter((seen) => seen.endpoint !== 'POST /v1/dashboard/links');
  assert.ok(others.length > 0);
  for (const seen of others) assert.equal(seen.headers['koala-version'], '1.0', seen.endpoint);
  assert.equal(linksSent()[0]?.headers['koala-version'], '1.3');
});

test('--json prints the link, when it ends and the notice', async () => {
  const result = await koala(['dashboard', '--json']);
  assert.equal(result.exit, 0, result.stdout);
  assert.deepEqual(parsed(result.stdout), {
    link: `${stub.url}/dashboard/sign-in?code=${CODE}`,
    expiresAt: EXPIRES,
    notice: DASHBOARD_NOTICE,
  });
  assert.equal(result.stdout.split(CODE).length, 2);
});

test('an agent shell is refused before anything is sent', async () => {
  for (const marker of [
    'CLAUDE_CODE_SESSION_ID',
    'CLAUDECODE',
    'CODEX_THREAD_ID',
    'CLAUDE_PLUGIN_ROOT',
  ]) {
    for (const json of [true, false]) {
      const result = await koala(json ? ['dashboard', '--json'] : ['dashboard'], {
        ...box.env,
        [marker]: 's_agent',
      });
      assert.equal(result.exit, 1, marker);
      assert.ok(!`${result.stdout}${result.stderr}`.includes('dash_'), marker);
      if (json) {
        const error = parsed(result.stdout);
        assert.equal(error['code'], 'roleDenied', marker);
        assert.deepEqual(error['params'], { reason: 'person-only' });
      } else assert.match(result.stderr, /Only a person can do this, not an agent\./);
    }
  }
  assert.deepEqual(stub.seen, []);
});

test('a refusal from the room is shown in its own words, without any code it echoes', async () => {
  const echoed = `dash_${'echoed'.repeat(7)}`;
  stub.replies.set('POST /v1/dashboard/links', {
    status: 403,
    body: {
      error: {
        code: 'roleDenied',
        params: { reason: 'role', role: 'viewer', needs: ['owner'], echo: echoed },
        message: `Your role in this room is viewer. ${echoed}`,
        next: `Ask the room owner. ${echoed}`,
      },
    },
  });
  for (const json of [true, false]) {
    const result = await koala(json ? ['dashboard', '--json'] : ['dashboard']);
    assert.equal(result.exit, 1);
    const shown = `${result.stdout}${result.stderr}`;
    assert.ok(!shown.includes(echoed), shown);
    assert.match(shown, /Your role in this room is viewer\./);
    if (json) assert.equal(parsed(result.stdout)['code'], 'roleDenied');
  }
  // As the room words it, from the catalogue.
  const params = { reason: 'role' as const, role: 'viewer' as const, needs: ['owner' as const] };
  stub.replies.set('POST /v1/dashboard/links', {
    status: 403,
    body: {
      error: { code: 'roleDenied', params, ...describeFailure({ code: 'roleDenied', params }) },
    },
  });
  const plain = await koala(['dashboard']);
  assert.equal(plain.exit, 1);
  assert.match(plain.stderr, /Your role in this room is viewer, and this needs/);
});

test('a room server that knows 1.3 but is older says so', async () => {
  const params = { serverVersion: '1.2', requestVersion: '1.3', upgrade: 'server' as const };
  const words = describeFailure({ code: 'versionMismatch', params });
  stub.replies.set('POST /v1/dashboard/links', {
    status: 426,
    body: { error: { code: 'versionMismatch', params, ...words } },
  });
  const result = await koala(['dashboard']);
  assert.equal(result.exit, 4);
  assert.match(result.stderr, /The room server is too old for your koalacode\./);
});

test('a room server on 1.1 or 1.2, which does not know the endpoint, is too old', async () => {
  // As those servers answer (packages/server/src/http.ts before KC-130): the path, before the version.
  const params = { what: 'endpoint' as const };
  stub.replies.set('POST /v1/dashboard/links', {
    status: 404,
    body: { error: { code: 'notFound', params, ...describeFailure({ code: 'notFound', params }) } },
  });
  const text = await koala(['dashboard']);
  assert.equal(text.exit, 4);
  assert.equal(
    text.stderr,
    'The room server is too old for your koalacode.\nAsk the person who runs the server to update it.\n',
  );
  const json = await koala(['dashboard', '--json']);
  assert.equal(json.exit, 4);
  assert.equal(parsed(json.stdout)['code'], 'versionMismatch');
  // Any other notFound keeps its own words.
  const item = { what: 'item' as const };
  stub.replies.set('POST /v1/dashboard/links', {
    status: 404,
    body: {
      error: {
        code: 'notFound',
        params: item,
        ...describeFailure({ code: 'notFound', params: item }),
      },
    },
  });
  const other = await koala(['dashboard']);
  assert.equal(other.exit, 1);
  assert.match(other.stderr, /That item does not exist/);
});

test('names that contain dash_ are printed as they are, in text and --json', async () => {
  const example = EXAMPLES['GET /v1/status'].response;
  const globs = ['src/dash_board/**', 'lib/dash_table.ts'];
  stub.replies.set('GET /v1/status', {
    body: { ...example, leases: example.leases.map((lease) => ({ ...lease, globs })) },
  });
  const text = await koala(['status']);
  assert.equal(text.exit, 0, text.stderr);
  for (const glob of globs) assert.ok(text.stdout.includes(glob), text.stdout);
  assert.ok(!text.stdout.includes('[redacted]'), text.stdout);
  const json = await koala(['status', '--json']);
  assert.equal(json.exit, 0, json.stdout);
  const leases = parsed(json.stdout)['leases'] as { globs: string[] }[];
  assert.deepEqual(leases[0]?.globs, globs);
});

test('a malformed or token-shaped code is never printed', async () => {
  const bad: unknown[] = [
    'dash_',
    `dash_${'a'.repeat(31)}`,
    'dash_two words',
    'dash_dots.and~tilde',
    `DASH_${'sample'.repeat(7)}`,
    `${CODE}\n`,
    `dash_${'a'.repeat(257)}`,
    `${CODE}?next=x`,
    'inv_sample',
    TOKEN,
    `dash_${TOKEN}`,
    `dash_x${TOKEN}`,
    // Not this member's token, which the client already hides, but shaped like one.
    `dash_kc_${'other'.repeat(8)}`,
    42,
    null,
  ];
  for (const code of bad) {
    stub.replies.set('POST /v1/dashboard/links', { body: { code, expiresAt: EXPIRES } });
    for (const json of [true, false]) {
      const result = await koala(json ? ['dashboard', '--json'] : ['dashboard']);
      const shown = `${result.stdout}${result.stderr}`;
      assert.equal(result.exit, 1, `${String(code)}: ${shown}`);
      assert.ok(!shown.includes('canary'), shown);
      assert.ok(!shown.includes('sign-in?code='), shown);
      if (typeof code === 'string' && code.length > 5) assert.ok(!shown.includes(code), shown);
      assert.match(shown, /The room server sent a dashboard link that koala will not print\./);
    }
  }
  for (const expiresAt of ['soon', null, '2027-03-04']) {
    stub.replies.set('POST /v1/dashboard/links', { body: { code: CODE, expiresAt } });
    const result = await koala(['dashboard']);
    assert.equal(result.exit, 1);
    assert.ok(!`${result.stdout}${result.stderr}`.includes(CODE));
  }
});

test('an unreachable room server is reported, and nothing is printed as a link', async () => {
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const port = (closed.address() as AddressInfo).port;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  connect(`http://127.0.0.1:${port}`);
  const result = await koala(['dashboard', '--json']);
  assert.equal(result.exit, 3, result.stdout);
  assert.equal(parsed(result.stdout)['code'], 'roomUnreachable');
  assert.ok(!result.stdout.includes('sign-in'));
});

test('the help lists it', async () => {
  const result = await koala(['help']);
  assert.match(result.stdout, /dashboard {2,}Print a one-time link/);
});
