/**
 * KC-264. Issue #100. `koala revoke <member>` against the stub room.
 *
 * Purity: I/O. A temporary HOME and repository, and a stub server on loopback only.
 * Reads: only its own temporary files. All data is made up.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { after, beforeEach, test } from 'node:test';
import { describeFailure, type Failure } from '@koalacode/core';
import { run } from '../src/cli.ts';
import { saveConnection } from '../src/config/index.ts';
import { inviteLink } from '../src/init.ts';
import type { Ask } from '../src/prompt.ts';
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

/** Shaped like a room token, but not the client's own, so the client does not redact it first. */
const OTHER_TOKEN = `kc_${'synthetic'.repeat(4)}`;

const caps = { toolCallsPerDay: null, approvalsPerDay: null };
const member = (id: string, name: string, state = 'active', role = 'contributor') => ({
  id,
  name,
  role,
  state,
  caps,
  joinedAt: state === 'invited' ? null : '2027-03-04T09:00:00.000Z',
});
const MEMBERS = [
  member('m_ana', 'ana', 'active', 'owner'),
  member('m_sam', 'sam'),
  member('m_dash', '-x'),
  member('-m_dash', 'dashed'),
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

async function koala(args: string[], more: { ask?: Ask; timeoutMs?: number } = {}) {
  let stdout = '';
  let stderr = '';
  const exit = await run(args, {
    cwd: box.repo,
    env: box.env,
    ask: more.ask ?? null,
    timeoutMs: more.timeoutMs,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { exit, stdout, stderr };
}
const revoke = (...args: string[]) => koala(['revoke', ...args]);

/** The retry a message prints, split into words by a real shell, as a person would paste it. */
function printedRetry(text: string): string[] {
  const command = /`koala (revoke [^`]*)`/.exec(text)?.[1];
  assert.ok(command, text);
  const split = spawnSync(
    '/bin/sh',
    ['-c', `for word in ${command}; do printf '%s\\0' "$word"; done`],
    {
      encoding: 'utf8',
    },
  );
  assert.equal(split.status, 0, split.stderr);
  return split.stdout.split('\0').slice(0, -1);
}

const sent = () => stub.seen.map(({ endpoint }) => endpoint);
const changes = () => sent().filter((endpoint) => endpoint.startsWith('POST'));
const BOTH = ['POST /v1/members/{id}/revoke', 'POST /v1/members/{id}/invites'];

test('the owner revokes a member by name, then gets a new invite link', async () => {
  const { exit, stdout, stderr } = await revoke('sam', '--yes');
  assert.equal(exit, 0, stderr);
  assert.deepEqual(sent(), ['GET /v1/members', ...BOTH]);
  assert.deepEqual(
    stub.seen.map(({ path }) => path),
    ['/v1/members', '/v1/members/m_sam/revoke', '/v1/members/m_sam/invites'],
  );
  for (const seen of stub.seen) assert.equal(seen.headers['authorization'], `Bearer ${TOKEN}`);
  assert.ok(stdout.includes(`sam: ${stub.url}/join#inv_example`), stdout);
  assert.match(stdout, /sam's old token no longer works: 1 token was revoked/);
  assert.match(stdout, /It works only on this computer\./);
  assert.match(stdout, /koala uninstall/);
});

test('an id is matched before a name', async () => {
  stub.replies.set('GET /v1/members', {
    body: { items: [...MEMBERS, member('m_pat', 'm-sam')] },
  });
  assert.equal((await revoke('m_sam', '--yes')).exit, 0);
  assert.equal(stub.seen[1]?.path, '/v1/members/m_sam/revoke');
});

test('the count of revoked tokens decides what is said', async () => {
  stub.replies.set('POST /v1/members/{id}/revoke', { body: { tokensRevoked: 0 } });
  const never = await revoke('sam', '--yes');
  assert.match(never.stdout, /sam had no token to revoke, and any unused invite link/);
  assert.doesNotMatch(never.stdout, /old token/);
  stub.replies.set('POST /v1/members/{id}/revoke', { body: { tokensRevoked: 2 } });
  assert.match((await revoke('sam', '--yes')).stdout, /2 tokens were revoked/);
  stub.replies.set('POST /v1/members/{id}/revoke', { body: { tokensRevoked: '1' } });
  const odd = await revoke('sam', '--yes', '--json');
  assert.equal(JSON.parse(odd.stdout).revoked.tokensRevoked, null);
  assert.match(JSON.parse(odd.stdout).notice, /old tokens, if any, are revoked/);
});

test('--json prints the link and what was revoked', async () => {
  const { exit, stdout } = await revoke('sam', '--yes', '--json');
  assert.equal(exit, 0, stdout);
  const result = JSON.parse(stdout);
  assert.deepEqual(result.invites, [{ name: 'sam', link: `${stub.url}/join#inv_example` }]);
  assert.deepEqual(result.revoked, { memberId: 'm_sam', name: 'sam', tokensRevoked: 1 });
  assert.match(result.notice, /old token no longer works/);
});

test('it asks first, naming the member, and --yes skips the question', async () => {
  const asked: string[] = [];
  const answer =
    (reply: string | null): Ask =>
    async (question) => {
      // At a terminal the invite address is asked first, as in `koala init`: take the default.
      if (question.startsWith('Only this computer')) return '';
      asked.push(question);
      return reply;
    };
  const declined = await koala(['revoke', 'sam'], { ask: answer('n') });
  assert.equal(declined.exit, 0);
  assert.match(declined.stdout, /Nothing was changed/);
  assert.match(asked[0] ?? '', /Revoke sam\?/);
  assert.match(asked[0] ?? '', /m_sam/);
  assert.deepEqual(changes(), []);

  const agreed = await koala(['revoke', 'sam'], { ask: answer('y') });
  assert.equal(agreed.exit, 0, agreed.stderr);
  assert.deepEqual(changes(), BOTH);
});

test('without a terminal, or with --json, it needs --yes', async () => {
  for (const args of [['sam'], ['sam', '--json']]) {
    const { exit, stdout, stderr } = await revoke(...args);
    assert.equal(exit, 2, args.join(' '));
    assert.match(`${stdout}${stderr}`, /--yes/);
  }
  // --json never asks, even at a terminal.
  const json = await koala(['revoke', 'sam', '--json'], { ask: async () => 'y' });
  assert.equal(json.exit, 2);
  assert.deepEqual(changes(), []);
});

test('--network gives a link at the server’s HTTPS address', async () => {
  const { exit, stdout } = await revoke('sam', '--yes', '--network', 'https://room.example');
  assert.equal(exit, 0, stdout);
  assert.ok(stdout.includes('sam: https://room.example/join#inv_example'), stdout);
  assert.doesNotMatch(stdout, /only on this computer/);
});

test('a bad --network is refused before anything changes', async () => {
  const { exit } = await revoke('sam', '--yes', '--network', 'http://room.example');
  assert.equal(exit, 2);
  assert.deepEqual(changes(), []);
});

test('an agent shell is refused before anything is sent', async () => {
  for (const key of ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'CLAUDE_PLUGIN_ROOT']) {
    box.env[key] = 'synthetic-session';
    const { exit, stdout } = await revoke('sam', '--yes', '--json');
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
  const { exit, stdout } = await revoke('sam', '--yes', '--json');
  assert.equal(exit, 1);
  assert.equal(JSON.parse(stdout).code, 'roleDenied');
  assert.deepEqual(changes(), []);

  // Refused at the revoke itself: no invite is asked for.
  stub.replies.set('GET /v1/members', { body: { items: MEMBERS } });
  stub.replies.set('POST /v1/members/{id}/revoke', { status: 403, body: notOwner });
  const text = await revoke('sam', '--yes');
  assert.equal(text.exit, 1);
  assert.match(text.stderr, /Your role in this room is operator/);
  assert.doesNotMatch(text.stderr, /no longer works|revoked/);
  assert.deepEqual(changes(), ['POST /v1/members/{id}/revoke']);
});

test('an unknown or forgotten member is refused, and nothing changes', async () => {
  for (const target of ['pat', 'SAM', 'forgotten-1', 'm_old']) {
    const { exit, stdout } = await revoke(target, '--yes', '--json');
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
  const { exit, stdout } = await revoke('sam', '--yes', '--json');
  assert.equal(exit, 1);
  assert.equal(JSON.parse(stdout).code, 'notFound');
  assert.deepEqual(changes(), ['POST /v1/members/{id}/revoke']);
});

test('two members with the same name are refused, asking for the id', async () => {
  stub.replies.set('GET /v1/members', {
    body: { items: [...MEMBERS, member('m_sam2', 'sam')] },
  });
  const { exit, stdout } = await revoke('sam', '--yes', '--json');
  assert.equal(exit, 1);
  const error = JSON.parse(stdout);
  assert.match(error.message, /More than one member is called sam/);
  assert.match(error.next, /m_sam, m_sam2/);
  assert.deepEqual(changes(), []);
  assert.equal((await revoke('m_sam2', '--yes')).exit, 0);
  assert.equal(stub.seen.at(-2)?.path, '/v1/members/m_sam2/revoke');
});

test('a member name koala cannot show safely is never printed, and nothing changes', async () => {
  for (const name of ['s\u001b[2Jam', 'sa‮m', 'sa\nm', OTHER_TOKEN, 'Sam']) {
    stub.seen.length = 0;
    stub.replies.set('GET /v1/members', { body: { items: [member('m_s', name)] } });
    for (const json of [[], ['--json']]) {
      const { exit, stdout, stderr } = await revoke('m_s', '--yes', ...json);
      assert.equal(exit, 1, JSON.stringify(name));
      assert.match(`${stdout}${stderr}`, /cannot show safely/);
      assert.ok(!`${stdout}${stderr}`.includes(name), JSON.stringify(name));
    }
    assert.deepEqual(changes(), []);
  }
});

test('the owner cannot revoke their own token with it', async () => {
  // An owner who has not joined yet cannot run the command, so does not count.
  stub.replies.set('GET /v1/members', {
    body: { items: [...MEMBERS, member('m_new', 'new-owner', 'invited', 'owner')] },
  });
  const alone = await revoke('ana', '--yes');
  assert.equal(alone.exit, 2);
  assert.match(alone.stderr, /cannot revoke your own token/);
  assert.match(alone.stderr, /koala init --resume --members <new-name>:owner/);
  stub.replies.set('GET /v1/members', {
    body: { items: [...MEMBERS, member('m_bo', 'bo', 'active', 'owner')] },
  });
  const other = await revoke('m_ana', '--yes');
  assert.equal(other.exit, 2);
  assert.match(other.stderr, /Ask another owner to run `koala revoke ana`/);
  assert.deepEqual(changes(), []);
});

test('when the invite fails after the revoke, it says what was revoked and how to retry', async () => {
  stub.replies.set('POST /v1/members/{id}/invites', {
    status: 404,
    body: denial({ code: 'notFound', params: { what: 'item' } }),
  });
  const json = await revoke('sam', '--yes', '--json', '--network', 'https://room.example');
  assert.equal(json.exit, 1);
  const error = JSON.parse(json.stdout);
  assert.equal(error.code, 'notFound');
  assert.equal(error.params.revoked, true);
  assert.equal(error.params.memberId, 'm_sam');
  assert.match(error.message, /^sam's old token no longer works: 1 token was revoked/);
  assert.match(error.message, /The new invite link could not be issued/);
  assert.ok(
    error.next.includes("run `koala revoke --network 'https://room.example' --yes --json m_sam`"),
    error.next,
  );
  assert.deepEqual(changes(), BOTH);

  // The member is retried by id, after `--` when the id starts with a dash.
  const dash = await revoke('--yes', 'dashed');
  assert.match(dash.stderr, /run `koala revoke --network local --yes -- -m_dash`/);
  stub.replies.delete('POST /v1/members/{id}/invites');
  assert.equal((await revoke(...printedRetry(dash.stderr).slice(1))).exit, 0);
});

test('the printed retry uses the address that was chosen, and works as printed', async () => {
  const failing = {
    status: 404,
    body: denial({ code: 'notFound', params: { what: 'item' } }),
  };
  const address = "https://room.example/it's";
  const typed: Ask = async (question) =>
    question.startsWith('Only this computer') ? address : 'y';
  const cases: { args: string[]; ask?: Ask; link: string }[] = [
    { args: ['sam'], ask: typed, link: `${address}/join#inv_example` },
    { args: ['sam', '--yes', '--network', address], link: `${address}/join#inv_example` },
    { args: ['sam', '--yes', '--network', 'local'], link: `${stub.url}/join#inv_example` },
  ];
  for (const { args, ask, link } of cases) {
    stub.replies.set('POST /v1/members/{id}/invites', failing);
    const failed = await koala(['revoke', ...args], ask ? { ask } : {});
    assert.equal(failed.exit, 1, failed.stderr);
    const retry = printedRetry(failed.stderr);
    stub.replies.delete('POST /v1/members/{id}/invites');
    const again = await koala(retry);
    assert.equal(again.exit, 0, `${retry.join(' ')}: ${again.stderr}`);
    assert.ok(again.stdout.includes(`sam: ${link}`), again.stdout);
  }
});

test('invite links distinguish whole tokens from incidental and embedded matches', () => {
  const link = (code: string) =>
    inviteLink(stub.url, { code, expiresAt: '2027-03-07T09:00:00.000Z' });
  const prefix = OTHER_TOKEN.slice(0, 3);
  const valid = `inv_${'a'.repeat(20)}${prefix}${'A'.repeat(20)}`;
  assert.equal(link(valid), `${stub.url}/join#${valid}`);
  assert.equal(link(`${prefix}x`), undefined);
  const partial = `x${prefix}${'a'.repeat(42)}`;
  assert.equal(link(partial), `${stub.url}/join#${partial}`);
  assert.equal(link(`${partial}-`), undefined);
  assert.equal(link(`${partial}__`), undefined);
});

test('an invite that contains a token is not a link, and is never printed', async () => {
  stub.replies.set('POST /v1/members/{id}/invites', {
    body: { code: `prefix${OTHER_TOKEN}123456-.suffix`, expiresAt: '2027-03-07T09:00:00.000Z' },
  });
  for (const json of [[], ['--json']]) {
    const { exit, stdout, stderr } = await revoke('sam', '--yes', ...json);
    assert.equal(exit, 1);
    assert.match(`${stdout}${stderr}`, /old token no longer works/);
    assert.match(`${stdout}${stderr}`, /koala revoke --network local --yes/);
    assert.ok(!`${stdout}${stderr}`.includes(OTHER_TOKEN));
  }
});

test('a rate-limited invite keeps the time to wait', async () => {
  stub.replies.set('POST /v1/members/{id}/invites', {
    status: 429,
    body: denial({ code: 'rateLimited', params: { retryAfterSeconds: 30 } }),
  });
  const { exit, stderr } = await revoke('sam', '--yes');
  assert.equal(exit, 1);
  assert.match(
    stderr,
    /Wait 30 seconds, then try again\. Then run `koala revoke --network local --yes m_sam`/,
  );
});

test('a lost answer says the outcome is unknown, and that running again is safe', async () => {
  const lost = { body: 'not json' };
  const slow = { delayMs: 400, body: { tokensRevoked: 1 } };
  for (const reply of [lost, slow]) {
    stub.replies.set('POST /v1/members/{id}/revoke', reply);
    const { exit, stderr } = await koala(['revoke', 'sam', '--yes'], { timeoutMs: 100 });
    assert.equal(exit, 3);
    const json = await koala(['revoke', 'sam', '--yes', '--json'], { timeoutMs: 100 });
    assert.equal(JSON.parse(json.stdout).params.revoked, null);
    assert.match(stderr, /cannot tell whether sam's tokens were revoked/);
    assert.match(stderr, /safe to run again/);
    assert.doesNotMatch(stderr, /no longer works/);
  }
  stub.replies.delete('POST /v1/members/{id}/revoke');
  for (const reply of [lost, { ...slow, body: { code: 'inv_x', expiresAt: null } }]) {
    stub.replies.set('POST /v1/members/{id}/invites', reply);
    const { exit, stdout } = await koala(['revoke', 'sam', '--yes', '--json'], { timeoutMs: 100 });
    assert.equal(exit, 3);
    const error = JSON.parse(stdout);
    assert.equal(error.params.revoked, true);
    assert.match(error.message, /old token no longer works/);
    assert.match(error.message, /cannot tell whether one was issued/);
    assert.match(error.next, /safe to run again/);
  }
});

test('without a member name it is a usage error', async () => {
  const { exit, stderr } = await revoke();
  assert.equal(exit, 2);
  assert.match(stderr, /Name the member to revoke/);
  assert.deepEqual(sent(), []);
});
