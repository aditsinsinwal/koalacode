/**
 * KC-233. Loopback integration tests. Reads only synthetic room and sandbox data.
 */
import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import {
  describeFailure,
  type Failure,
  HTTP_STATUS,
  redact,
  SUGGESTED_SETTINGS,
} from '@koalacode/core';
import { ERROR_EXAMPLES, EXAMPLES } from '../../core/test/api-examples.ts';
import { startServer } from '../../server/src/index.ts';
import { run } from '../src/cli.ts';
import { type ClientResult, createClient } from '../src/client/index.ts';
import { type Connection, saveConnection } from '../src/config/index.ts';
import type { Ask } from '../src/prompt.ts';
import { type Sandbox, sandbox, TOKEN } from './sandbox.ts';
import { startStub } from './stub-server.ts';

function setup(t: TestContext) {
  const box = sandbox();
  t.after(box.remove);
  return box;
}

function connect(box: Sandbox, connection: Connection) {
  const { repo: cwd, env } = box;
  assert.ok(saveConnection(cwd, connection, { env, platform: process.platform }).ok);
  return async (argv: string[], status = 0, ask: Ask | null = null) => {
    let out = '',
      err = '';
    const exit = await run(argv, {
      cwd,
      env,
      stdout: (s) => {
        out += s;
      },
      stderr: (s) => {
        err += s;
      },
      ask,
    });
    assert.equal(exit, status, `${argv[0]} ${err}`);
    assert.equal(argv.includes('--json') || !exit ? err : out, '');
    return out || err;
  };
}

function unwrap<T>(reply: ClientResult<T>) {
  if (!reply.ok) assert.fail(reply.error.message);
  return reply.value;
}

async function real(t: TestContext) {
  const box = setup(t);
  const started = await startServer({ file: join(box.root, 'room.db') });
  assert.ok(started.ok);
  const server = started.value;
  t.after(() => server.close());
  const serverUrl = server.url;
  const clientFor = (token: string) =>
    createClient({ serverUrl, token, client: 'cli', timeoutMs: 10000 });
  const owner = unwrap(
    await clientFor('').call('POST /v1/room', {
      body: {
        setupCode: server.setupCode ?? '',
        ownerName: 'ana',
        settings: {
          ...SUGGESTED_SETTINGS,
          roomName: 'Harbour',
          retention: { events: { keep: 'days', days: 90 }, content: { keep: 'until-deleted' } },
        },
      },
    }),
  );
  const cli = connect(box, { ...owner, serverUrl });
  const client = clientFor(owner.token);
  const request = async () =>
    unwrap(
      await client.call('POST /v1/approvals', {
        body: {
          subject: { actionClass: 'role-change', memberId: owner.member.id, role: 'operator' },
        },
      }),
    );
  return { box, cli, client, request, serverUrl, clientFor };
}

for (const json of [false, true]) {
  const flags = json ? ['--json'] : [];
  const mode = json ? 'JSON' : 'text';
  test(`real status, claim, release and limits ${mode}`, async (t) => {
    const { cli } = await real(t);
    const claimed = await cli(['claim', 'src/**', 'lib/**', '--reason-free', ...flags]);
    const status = await cli(['status', ...flags]);
    const id = json ? JSON.parse(status).leases[0].id : claimed.split(' ')[0];
    assert.ok(
      status.includes(id) &&
        status.includes('Harbour') &&
        status.includes('owner') &&
        status.includes('ana'),
    );
    assert.match(status, /unread.?nudges/i);
    assert.match(status, /open.?handoffs/i);
    assert.match(claimed, /fence.*expires/);
    assert.match(await cli(['release', id, ...flags]), new RegExp(id));
    await cli(['claim', 'other/**']);
    await cli(['release', '--all', ...flags]);
    assert.deepEqual(JSON.parse(await cli(['status', '--json'])).leases, []);
    await checkFailure(
      cli,
      ['release', 'missing'],
      { code: 'notFound', params: { what: 'item' } },
      json,
    );
    await checkFailure(
      cli,
      ['claim', 'x'.repeat(1025)],
      { code: 'invalidInput', params: { field: 'globs[0]', problem: 'too-long' } },
      json,
    );
  });
  for (const verb of ['approve', 'deny']) {
    test(`real ${verb} requires explicit id ${mode}`, async (t) => {
      const { cli, request, client } = await real(t);
      const { id } = await request();
      const list = await cli([verb, ...flags]);
      assert.ok(list.includes(id));
      if (!json) assert.match(list, /koala approve/);
      assert.equal(unwrap(await client.call('GET /v1/approvals/{id}', { id })).state, 'pending');
      const state = verb === 'approve' ? 'approved' : 'denied';
      assert.ok((await cli([verb, id, ...flags])).includes(state));
      await checkFailure(
        cli,
        [verb, id],
        { code: 'alreadyDecided', params: { what: 'approval' } },
        json,
      );
      await checkFailure(
        cli,
        [verb, 'missing'],
        { code: 'notFound', params: { what: 'item' } },
        json,
      );
    });
  }
  test(`contract fake members, settings and retention confirmation ${mode}`, async (t) => {
    const { cli, stub } = await fake(t);
    assert.match(await cli(['members', ...flags]), /contributor/);
    assert.match(await cli(['settings', ...flags]), /open-reads/);
    assert.match(await cli(['settings', 'retention', ...flags]), /90/);
    const change = ['settings', 'retention', '30', ...flags];
    assert.match(await cli(change, 2), /--yes/);
    if (!json) await cli(change, 0, async () => 'no');
    assert.ok(!stub.seen.some((s) => s.endpoint === 'PATCH /v1/settings'));
    assert.match(await cli(json ? [...change, '--yes'] : change, 0, async () => 'yes'), /30/);
    assert.deepEqual(stub.seen.at(-1)?.body, {
      retention: { events: { keep: 'days', days: 30 }, content: { keep: 'until-deleted' } },
    });
  });
  test(`contract fake tasks, nudges and handoffs ${mode}`, async (t) => {
    const { cli, stub } = await fake(t);
    assert.match(await cli(['tasks', '--mine', '--open', ...flags]), /booking/);
    assert.equal(stub.seen.at(-1)?.path, '/v1/tasks?assigneeId=m_sam&state=open');
    for (const shared of [false, true]) {
      const channel = shared ? 'shared' : 'private';
      const text = 'Can I have src/api after lunch?';
      stub.replies.set('POST /v1/nudges', {
        body: { ...EXAMPLES['POST /v1/nudges'].response, channel },
      });
      assert.ok(
        (await cli(['nudge', 'sam', text, ...(shared ? ['--shared'] : []), ...flags])).includes(
          channel,
        ),
      );
      assert.deepEqual(stub.seen.at(-1)?.body, { channel, toMemberId: 'm_sam', text });
    }
    assert.match(await cli(['nudge', '--read', ...flags]), /after lunch/);
    assert.equal(stub.seen.at(-2)?.path, '/v1/nudges?unread=true');
    assert.equal(stub.seen.at(-1)?.endpoint, 'POST /v1/nudges/read');
    assert.deepEqual(stub.seen.at(-1)?.body, { nudgeIds: ['n_1'] });
    const ids = stub.seen.slice(-2).map((s) => s.headers['koala-correlation']);
    assert.ok(
      ids[0] && ids[0] === ids[1] && ids[0] !== stub.seen.at(-3)?.headers['koala-correlation'],
    );
    assert.match(await cli(['handoff', ...flags]), /endpoint/);
    assert.equal(stub.seen.at(-1)?.path, '/v1/handoffs?state=open&to=me');
    const send = [
      'handoff',
      'sam',
      '--done',
      'Built',
      '--remaining',
      'Test',
      '--open-questions',
      'When?',
      ...flags,
    ];
    await cli(send, 2);
    if (!json) await cli(send, 0, async () => 'n');
    assert.ok(!stub.seen.some((s) => s.endpoint === 'POST /v1/handoffs'));
    assert.match(await cli([...send, '--yes']), /h_1/);
    assert.deepEqual(stub.seen.at(-1)?.body, {
      to: { memberId: 'm_sam', client: null },
      confirmedByMember: true,
      draftedBy: 'member',
      done: 'Built',
      remaining: 'Test',
      openQuestions: 'When?',
    });
    assert.match(await cli(['handoff', '--accept', 'h_1', ...flags]), /accepted/);
    assert.equal(stub.seen.at(-1)?.path, '/v1/handoffs/h_1/accept');
  });
  test(`contract fake export mode and overwrite ${mode}`, async (t) => {
    const { box, cli } = await fake(t);
    const path = join(box.repo, 'room.json');
    const args = ['export', '--out', 'room.json', ...flags];
    const output = await cli(args);
    assert.ok(output.includes('room.json') && !output.includes('checkpointPublicKey'));
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), EXAMPLES['GET /v1/export'].response);
    writeFileSync(path, 'keep');
    await cli(args, 2);
    assert.equal(readFileSync(path, 'utf8'), 'keep');
    await cli([...args, '--force']);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.match(readFileSync(path, 'utf8'), /checkpointPublicKey/);
  });
}

test('real Koala-Session header and ended session', async (t) => {
  const { cli, client, box } = await real(t);
  const id = 'session_one';
  unwrap(
    await client.call('POST /v1/sessions', {
      body: {
        sessionId: id,
        client: 'claude-code',
        model: 'unknown',
        branch: null,
        worktree: null,
      },
    }),
  );
  box.env['CLAUDE_CODE_SESSION_ID'] = id;
  assert.equal(
    JSON.parse(await cli(['claim', 'src/**', '--json'])).holder,
    `agent:claude-code:${id}`,
  );
  unwrap(await client.call('POST /v1/sessions/{id}/end', { id, body: { leases: 'release' } }));
  for (const json of [false, true])
    await checkFailure(
      cli,
      ['status'],
      { code: 'principalUnresolved', params: { reason: 'session-ended' } },
      json,
    );
});

test('real conflict identifies holder and suggests nudge', async (t) => {
  const { cli, client, clientFor } = await real(t);
  const { invite } = unwrap(
    await client.call('POST /v1/members', { body: { name: 'sam', role: 'contributor' } }),
  );
  const { token } = unwrap(
    await clientFor('').call('POST /v1/join', { body: { inviteCode: invite.code } }),
  );
  const lease = unwrap(
    await clientFor(token).call('POST /v1/leases', { body: { globs: ['src/**'] } }),
  );
  assert.match(await cli(['claim', 'src/**'], 1), /sam.*\n.*koala nudge/);
  assert.equal(JSON.parse(await cli(['claim', 'src/**', '--json'], 1)).code, 'leaseConflict');
  await cli(['release', '--all']);
  assert.equal(unwrap(await client.call('GET /v1/leases')).items[0]?.id, lease.id);
});

test('contract fake distinguishes a missing endpoint from a missing item', async (t) => {
  const { cli, stub } = await fake(t);
  const failure = { code: 'notFound', params: { what: 'endpoint' } } as const;
  stub.replies.set('GET /v1/tasks', {
    status: 404,
    body: { error: { ...failure, ...describeFailure(failure) } },
  });
  assert.match(await cli(['tasks'], 1), /too old for `koala tasks`.*\nUpdate the server/i);
});

// KC-119, KC-126 and export: switch these contract examples to real() as routes land.
async function fake(t: TestContext) {
  const box = setup(t);
  const stub = await startStub();
  t.after(stub.close);
  const cli = connect(box, {
    serverUrl: stub.url,
    member: { id: 'm_sam', name: 'sam' },
    room: { id: 'r_1', name: 'Harbour' },
    token: TOKEN,
    expiresAt: null,
  });
  return { box, stub, cli };
}

for (const verb of ['approve', 'deny']) {
  test(`${verb} refuses an agent before HTTP`, async (t) => {
    const { box, cli, stub } = await fake(t);
    box.env['CLAUDE_CODE_SESSION_ID'] = 'agent_one';
    for (const json of [false, true])
      await checkFailure(
        cli,
        [verb, 'a_1'],
        { code: 'roleDenied', params: { reason: 'person-only' } },
        json,
      );
    assert.equal(stub.seen.length, 0);
  });
}

test('contract fake never echoes raw nudge input', async (t) => {
  const { cli, stub } = await fake(t);
  const secret = ['gh', 'p', '_', 'a'.repeat(36)].join('');
  const text = `Please check ${secret}`;
  assert.ok(!redact(text).includes(secret));
  stub.replies.set('POST /v1/nudges', {
    body: { ...EXAMPLES['POST /v1/nudges'].response, text: redact(text) },
  });
  for (const flags of [[], ['--json']]) {
    const output = await cli(['nudge', 'sam', text, ...flags]);
    assert.ok(JSON.stringify(stub.seen.at(-1)?.body).includes(secret));
    assert.ok(!output.includes(secret));
  }
});

async function checkFailure(
  cli: ReturnType<typeof connect>,
  args: string[],
  failure: Failure,
  json: boolean,
) {
  const { code } = failure;
  const exit =
    code === 'roomUnreachable' ? 3 : code === 'versionMismatch' || code === 'tokenInvalid' ? 4 : 1;
  const output = await cli(json ? [...args, '--json'] : args, exit);
  const words = describeFailure(failure);
  if (json) assert.deepEqual(JSON.parse(output), { ...failure, ...words });
  else assert.equal(output, `${words.message}\n${words.next}\n`);
}

test('contract fake catalogue messages, next steps and exit codes', async (t) => {
  const { cli, stub } = await fake(t);
  for (const code of [
    'roleDenied',
    'tokenInvalid',
    'versionMismatch',
    'rateLimited',
    'roomUnreachable',
    'principalUnresolved',
    'invalidInput',
    'capReached',
    'notFound',
    'alreadyDecided',
  ] as const) {
    const failure = {
      code,
      params: code === 'alreadyDecided' ? { what: 'handoff' } : ERROR_EXAMPLES[code],
    } as Failure;
    const decision = code === 'alreadyDecided' || code === 'notFound';
    const endpoint = decision ? 'POST /v1/handoffs/{id}/accept' : 'GET /v1/settings';
    stub.replies.set(endpoint, {
      status: HTTP_STATUS[code],
      body: { error: { ...failure, ...describeFailure(failure) } },
    });
    for (const json of [false, true])
      await checkFailure(
        cli,
        decision ? ['handoff', '--accept', 'h_1'] : ['settings'],
        failure,
        json,
      );
  }
});

test('contract fake confirms the edited handoff and hides sensitive text', async (t) => {
  const { box, stub, cli } = await fake(t);
  const editor = join(box.bin, 'editor');
  const secret = ['gh', 'p', '_', 'b'.repeat(36)].join('');
  box.env['EDITOR'] = editor;
  box.env['SYNTHETIC'] = secret;
  writeFileSync(
    editor,
    `#!${process.execPath}
require('node:fs').writeFileSync(process.argv[2], JSON.stringify({done:process.env.SYNTHETIC,remaining:"Review",openQuestions:"When?"}));
`,
    { mode: 0o700 },
  );
  let prompted = false;
  const output = await cli(['handoff', 'sam'], 0, async (question) => {
    prompted = true;
    assert.ok(question.includes('Review') && !question.includes(secret));
    return 'yes';
  });
  assert.ok(prompted && !output.includes(secret));
  assert.ok(JSON.stringify(stub.seen.at(-1)?.body).includes(secret));
});

test('real approval refuses own request after another member joins', async (t) => {
  const { client, request, clientFor, cli } = await real(t);
  const { invite } = unwrap(
    await client.call('POST /v1/members', { body: { name: 'sam', role: 'operator' } }),
  );
  unwrap(await clientFor('').call('POST /v1/join', { body: { inviteCode: invite.code } }));
  const { id } = await request();
  for (const json of [false, true])
    await checkFailure(
      cli,
      ['approve', id],
      { code: 'roleDenied', params: { reason: 'own-request' } },
      json,
    );
});

test('contract fake owner role errors on settings, members and export', async (t) => {
  const { cli, stub } = await fake(t);
  const failure: Failure = {
    code: 'roleDenied',
    params: { reason: 'role', role: 'contributor', needs: ['owner'] },
  };
  for (const name of ['settings', 'members', 'export']) {
    stub.replies.set(`GET /v1/${name}`, {
      status: 403,
      body: { error: { ...failure, ...describeFailure(failure) } },
    });
    for (const json of [false, true])
      await checkFailure(
        cli,
        name === 'settings' ? [name, 'retention', '7', '--yes'] : [name],
        failure,
        json,
      );
  }
});
