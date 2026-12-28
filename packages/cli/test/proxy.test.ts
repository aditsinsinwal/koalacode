/**
 * Issue #85. The `koala` command never sends a room request through a proxy named in the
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
