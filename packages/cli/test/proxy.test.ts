/**
 * Issue #85. KC-265. The `koala` command never sends a room request through a proxy named in the
 * environment, which over plain http would see the invite code and the token.
 *
 * Purity: I/O. A temporary HOME, fake keychain tools, child Node processes and loopback only.
 * Reads: only its own temporary files. All data is made up.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { promisify } from 'node:util';
import { saveConnection } from '../src/config/index.ts';
import { sandbox, TOKEN } from './sandbox.ts';
import { startProxy, startStub } from './stub-server.ts';

const script = join(import.meta.dirname, '..', 'src', 'main.ts');
const stub = await startStub();
const proxy = await startProxy();
const box = sandbox(['security', 'secret-tool']);
/** Without a keychain the token is in a file, which `koala doctor` reads. */
const fileBox = sandbox();
after(() => {
  box.remove();
  fileBox.remove();
  stub.close();
  proxy.close();
});

/** Node reads `NODE_USE_ENV_PROXY` only as it starts, so `koala` runs in a child. */
const koala = (args: string[], { repo, env } = box) =>
  promisify(execFile)(process.execPath, [script, ...args], {
    cwd: repo,
    env: { ...env, ...proxy.env },
    encoding: 'utf8',
    timeout: 60_000,
  }).then(
    ({ stdout, stderr }) => ({ exit: 0, stdout, stderr }),
    (error: { code?: unknown; stdout?: string; stderr?: string }) => ({
      exit: error.code,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
    }),
  );

test('koala join and koala doctor never send through a proxy named in the environment', async () => {
  const room = { id: 'r_1', name: 'Harbour app' };
  const member = { id: 'm_sam', name: 'sam', role: 'contributor' };
  stub.replies.set('POST /v1/join', { body: { room, member, token: TOKEN, expiresAt: null } });
  const joined = await koala(['join', `${stub.url}/join#inv_synthetic`, '--yes']);
  assert.equal(joined.exit, 0, joined.stderr);
  const saved = saveConnection(
    fileBox.repo,
    { serverUrl: stub.url, token: TOKEN, room, member, expiresAt: null },
    { platform: 'linux', env: fileBox.env },
  );
  assert.ok(saved.ok);
  await koala(['doctor', '--json'], fileBox);
  assert.deepEqual(proxy.seen, []);
  assert.ok(stub.seen.some((seen) => seen.endpoint === 'POST /v1/join'));
  const status = stub.seen.find((seen) => seen.endpoint === 'GET /v1/status');
  assert.equal(status?.headers['authorization'], `Bearer ${TOKEN}`);
});

test('koala init sends the setup code and the owner token to the room, never to a proxy', async () => {
  const fresh = sandbox(['security', 'secret-tool']);
  try {
    stub.replies.set('POST /v1/room', {
      body: {
        room: { id: 'r_1', name: 'Harbour app' },
        member: { id: 'm_sam', name: 'sam', role: 'owner' },
        token: TOKEN,
        expiresAt: null,
      },
    });
    const before = stub.seen.length;
    const setupCode = 'setup_synthetic_0123456789';
    const init = await koala(
      [
        'init',
        '--server',
        stub.url,
        '--setup-code',
        setupCode,
        '--name',
        'Harbour app',
        '--owner',
        'sam',
        '--members',
        'pat:operator',
        '--retention',
        '7,30',
        '--json',
      ],
      fresh,
    );
    assert.deepEqual(proxy.seen, []);
    const sent = stub.seen.slice(before);
    const room = sent.find((seen) => seen.endpoint === 'POST /v1/room');
    assert.ok(room, `${init.stdout}${init.stderr}`);
    assert.equal((room?.body as { setupCode?: unknown } | null)?.setupCode, setupCode);
    assert.ok(
      sent.some(
        (seen) =>
          seen.endpoint !== 'POST /v1/room' && seen.headers['authorization'] === `Bearer ${TOKEN}`,
      ),
      `init sent no request with the owner token: ${sent.map((seen) => seen.endpoint).join(', ')} ${init.stdout}${init.stderr}`,
    );
  } finally {
    fresh.remove();
  }
});

test('an everyday command such as koala status never sends through a proxy', async () => {
  const saved = saveConnection(
    fileBox.repo,
    {
      serverUrl: stub.url,
      token: TOKEN,
      room: { id: 'r_1', name: 'Harbour app' },
      member: { id: 'm_sam', name: 'sam' },
      expiresAt: null,
    },
    { platform: 'linux', env: fileBox.env },
  );
  assert.ok(saved.ok);
  const before = stub.seen.length;
  const status = await koala(['status', '--json'], fileBox);
  assert.equal(status.exit, 0, status.stderr);
  assert.deepEqual(proxy.seen, []);
  assert.ok(
    stub.seen.slice(before).some((seen) => seen.headers['authorization'] === `Bearer ${TOKEN}`),
  );
});

test('koala dashboard never sends through a proxy, so no proxy sees the sign-in code', async () => {
  const saved = saveConnection(
    fileBox.repo,
    {
      serverUrl: stub.url,
      token: TOKEN,
      room: { id: 'r_1', name: 'Harbour app' },
      member: { id: 'm_sam', name: 'sam' },
      expiresAt: null,
    },
    { platform: 'linux', env: fileBox.env },
  );
  assert.ok(saved.ok);
  const code = `dash_${'sample'.repeat(7)}x`;
  stub.replies.set('POST /v1/dashboard/links', {
    body: { code, expiresAt: '2027-03-04T09:05:00.000Z' },
  });
  const before = stub.seen.length;
  const dashboard = await koala(['dashboard', '--json'], fileBox);
  assert.equal(dashboard.exit, 0, dashboard.stdout);
  assert.deepEqual(proxy.seen, []);
  const sent = stub.seen.slice(before).find((seen) => seen.endpoint === 'POST /v1/dashboard/links');
  assert.equal(sent?.headers['authorization'], `Bearer ${TOKEN}`);
  assert.equal(JSON.parse(dashboard.stdout).link, `${stub.url}/dashboard/sign-in?code=${code}`);
});

test('koala revoke sends the owner token to the room, never to a proxy', async () => {
  const saved = saveConnection(
    fileBox.repo,
    {
      serverUrl: stub.url,
      token: TOKEN,
      room: { id: 'r_1', name: 'Harbour app' },
      member: { id: 'm_sam', name: 'sam' },
      expiresAt: null,
    },
    { platform: 'linux', env: fileBox.env },
  );
  assert.ok(saved.ok);
  const pat = { id: 'm_pat', name: 'pat', role: 'contributor', state: 'active' };
  stub.replies.set('GET /v1/members', { body: { items: [pat] } });
  const before = stub.seen.length;
  try {
    const revoked = await koala(['revoke', 'pat', '--yes', '--json'], fileBox);
    assert.equal(revoked.exit, 0, revoked.stdout);
  } finally {
    stub.replies.delete('GET /v1/members');
  }
  assert.deepEqual(proxy.seen, []);
  const sent = stub.seen.slice(before);
  assert.ok(sent.some((seen) => seen.endpoint === 'POST /v1/members/{id}/invites'));
  assert.ok(sent.every((seen) => seen.headers['authorization'] === `Bearer ${TOKEN}`));
});
