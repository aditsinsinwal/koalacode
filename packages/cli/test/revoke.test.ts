/**
 * KC-264. Issue #100. `koala revoke <member>` against the stub room.
 *
 * Purity: I/O. A temporary HOME and repository, and a stub server on loopback only.
 * Reads: only its own temporary files. All data is made up.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { describeFailure, type Failure } from '@koalacode/core';
import { run } from '../src/cli.ts';
import { saveConnection } from '../src/config/index.ts';
import { sandbox, TOKEN } from './sandbox.ts';
import { startStub } from './stub-server.ts';

const box = sandbox();
const stub = await startStub();
after(() => {
  box.remove();
  stub.close();
});

const owner = { id: 'm_ana', name: 'ana', role: 'owner' };
const saved = saveConnection(
  box.repo,
  {
    serverUrl: stub.url,
    token: TOKEN,
    room: { id: 'r_1', name: 'Harbour app' },
    member: owner,
    expiresAt: null,
  },
  { platform: process.platform, env: box.env },
);
assert.ok(saved.ok);

const caps = { toolCallsPerDay: null, approvalsPerDay: null };
const member = (id: string, name: string, state = 'active') => ({
  id,
  name,
  role: 'contributor',
  state,
  caps,
  joinedAt: state === 'invited' ? null : '2027-03-04T09:00:00.000Z',
});
const MEMBERS = [
  { ...member('m_ana', 'ana'), role: 'owner' },
  member('m_sam', 'sam'),
  member('m_old', 'forgotten-1', 'forgotten'),
];

const denial = (failure: Failure) => ({ error: { ...failure, ...describeFailure(failure) } });

beforeEach(() => {
  stub.replies.clear();
  stub.seen.length = 0;
  stub.replies.set('GET /v1/members', { body: { items: MEMBERS } });
  for (const key of Object.keys(box.env)) {
    if (/CLAUDE|CODEX|PLUGIN/.test(key)) delete box.env[key];
  }
});

async function koala(...args: string[]) {
  let stdout = '';
  let stderr = '';
  const exit = await run(args, {
    cwd: box.repo,
    env: box.env,
    ask: null,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { exit, stdout, stderr };
}

const sent = () => stub.seen.map(({ endpoint }) => endpoint);
const changes = () => sent().filter((endpoint) => endpoint.startsWith('POST'));

test('the owner revokes a member by name, then gets a new invite link', async () => {
  const { exit, stdout, stderr } = await koala('revoke', 'sam');
  assert.equal(exit, 0, stderr);
  assert.deepEqual(sent(), [
    'GET /v1/members',
    'POST /v1/members/{id}/revoke',
    'POST /v1/members/{id}/invites',
  ]);
  assert.deepEqual(
    stub.seen.map(({ path }) => path),
    ['/v1/members', '/v1/members/m_sam/revoke', '/v1/members/m_sam/invites'],
  );
  for (const seen of stub.seen) assert.equal(seen.headers['authorization'], `Bearer ${TOKEN}`);
  assert.ok(stdout.includes(`sam: ${stub.url}/join#inv_example`), stdout);
  assert.match(stdout, /sam's old token is revoked and no longer works/);
  assert.match(stdout, /It works only on this computer\./);
  assert.match(stdout, /koala uninstall/);
});

test('a member can be named by id too', async () => {
  const { exit, stdout } = await koala('revoke', 'm_sam');
  assert.equal(exit, 0, stdout);
  assert.equal(stub.seen[1]?.path, '/v1/members/m_sam/revoke');
});

test('--json prints the link and what was revoked', async () => {
  const { exit, stdout } = await koala('revoke', 'sam', '--json');
  assert.equal(exit, 0, stdout);
  const result = JSON.parse(stdout);
  assert.deepEqual(result.invites, [{ name: 'sam', link: `${stub.url}/join#inv_example` }]);
  assert.deepEqual(result.revoked, { memberId: 'm_sam', name: 'sam', tokensRevoked: 1 });
  assert.match(result.notice, /old token is revoked and no longer works/);
});

test('--network gives a link at the server’s HTTPS address', async () => {
  const { exit, stdout } = await koala('revoke', 'sam', '--network', 'https://room.example');
  assert.equal(exit, 0, stdout);
  assert.ok(stdout.includes('sam: https://room.example/join#inv_example'), stdout);
  assert.doesNotMatch(stdout, /only on this computer/);
  assert.equal((await koala('revoke', 'sam', '--network', 'http://room.example')).exit, 2);
});

test('an agent shell is refused before anything is sent', async () => {
  for (const key of ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'CLAUDE_PLUGIN_ROOT']) {
    box.env[key] = 'synthetic-session';
    const { exit, stdout } = await koala('revoke', 'sam', '--json');
    delete box.env[key];
    assert.equal(exit, 1, key);
    const error = JSON.parse(stdout);
    assert.equal(error.code, 'roleDenied', key);
    assert.deepEqual(error.params, { reason: 'person-only' });
  }
  assert.deepEqual(sent(), []);
});

test('someone who is not an owner is refused, and nothing changes', async () => {
  const notOwner = denial({
    code: 'roleDenied',
    params: { reason: 'role', role: 'operator', needs: ['owner'] },
  });
  stub.replies.set('GET /v1/members', { status: 403, body: notOwner });
  const { exit, stdout } = await koala('revoke', 'sam', '--json');
  assert.equal(exit, 1);
  assert.equal(JSON.parse(stdout).code, 'roleDenied');
  assert.deepEqual(changes(), []);

  // Refused at the revoke itself: no invite is asked for.
  stub.replies.set('GET /v1/members', { body: { items: MEMBERS } });
  stub.replies.set('POST /v1/members/{id}/revoke', { status: 403, body: notOwner });
  const text = await koala('revoke', 'sam');
  assert.equal(text.exit, 1);
  assert.match(text.stderr, /Your role in this room is operator/);
  assert.doesNotMatch(text.stderr, /no longer works/);
  assert.deepEqual(changes(), ['POST /v1/members/{id}/revoke']);
});

test('an unknown or forgotten member is refused, and nothing changes', async () => {
  for (const target of ['pat', 'forgotten-1', 'm_old']) {
    const { exit, stdout } = await koala('revoke', target, '--json');
    assert.equal(exit, 1, target);
    const error = JSON.parse(stdout);
    assert.equal(error.code, 'notFound');
    assert.match(error.message, /No member of the room is called/);
  }
  assert.deepEqual(changes(), []);
  // The room's own answer, when the member went away in between.
  stub.replies.set('POST /v1/members/{id}/revoke', {
    status: 404,
    body: denial({ code: 'notFound', params: { what: 'item' } }),
  });
  const { exit, stdout } = await koala('revoke', 'sam', '--json');
  assert.equal(exit, 1);
  assert.equal(JSON.parse(stdout).code, 'notFound');
  assert.deepEqual(changes(), ['POST /v1/members/{id}/revoke']);
});

test('the owner cannot revoke their own token with it', async () => {
  const { exit, stderr } = await koala('revoke', 'ana');
  assert.equal(exit, 2);
  assert.match(stderr, /cannot revoke your own token/);
  assert.deepEqual(changes(), []);
});

test('when the invite fails after the revoke, it says the old token is revoked and how to retry', async () => {
  stub.replies.set('POST /v1/members/{id}/invites', {
    status: 404,
    body: denial({ code: 'notFound', params: { what: 'item' } }),
  });
  const json = await koala('revoke', 'sam', '--json');
  assert.equal(json.exit, 1);
  const error = JSON.parse(json.stdout);
  assert.equal(error.code, 'notFound');
  assert.equal(error.params.revoked, true);
  assert.equal(error.params.memberId, 'm_sam');
  assert.match(
    error.message,
    /^sam's old token is revoked and no longer works, but the new invite/,
  );
  assert.match(error.next, /run `koala revoke 'sam'` again/);
  assert.deepEqual(changes(), ['POST /v1/members/{id}/revoke', 'POST /v1/members/{id}/invites']);

  // An answer that is not a usable invite is no link either. It is never printed.
  stub.replies.set('POST /v1/members/{id}/invites', {
    body: { code: TOKEN, expiresAt: '2027-03-07T09:00:00.000Z' },
  });
  const text = await koala('revoke', 'sam');
  assert.equal(text.exit, 1);
  assert.match(text.stderr, /old token is revoked and no longer works/);
  assert.match(text.stderr, /koala revoke 'sam'/);
  assert.ok(!`${text.stdout}${text.stderr}`.includes(TOKEN));
  assert.equal(text.stdout, '');
});

test('without a member name it is a usage error', async () => {
  const { exit, stderr } = await koala('revoke');
  assert.equal(exit, 2);
  assert.match(stderr, /Name the member to revoke/);
  assert.deepEqual(sent(), []);
});
