/**
 * KC-280, KC-296. I/O confined to synthetic rooms on loopback and temporary files.
 * Reads CLI output, exported JSON and room state.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { run } from '../src/cli.ts';
import { saveConnection } from '../src/config/index.ts';
import { EXIT } from '../src/errors.ts';
import { exportCommand } from '../src/export.ts';
import { room } from './everyday-room.ts';
import { sandbox, TOKEN } from './sandbox.ts';
import { startStub } from './stub-server.ts';

test('export saves all room data privately and prints only a receipt', async (t) => {
  const { execute, repo, client, secondName } = await room(t);
  const expected = await client.call('GET /v1/export');
  assert.ok(expected.ok);
  symlinkSync(repo, join(repo, '../alias'));
  for (const args of [[], ['--out', 'inside.json'], ['--out', '../alias/inside.json']]) {
    const result = await execute('export', ...args);
    assert.notEqual(result.exit, 0);
    assert.match(result.stderr, /private items and nudges/);
    assert.match(result.stderr, /--out.*outside the repository/);
    assert.ok(!existsSync(join(repo, 'koala-export.json')));
    assert.ok(!existsSync(join(repo, 'inside.json')));
  }
  for (const [file, args] of [
    ['../koala-export.json', []],
    ['../private.json', ['--json']],
  ] as const) {
    const result = await execute('export', '--out', file, ...args);
    assert.equal(result.exit, 0);
    assert.equal(result.stderr, '');
    assert.ok(!result.stdout.includes(secondName));
    if (args.length) assert.deepEqual(JSON.parse(result.stdout), { file });
    else assert.match(result.stdout, /koala-export.json/);
    const path = join(repo, file);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const actual = JSON.parse(readFileSync(path, 'utf8'));
    assert.ok(actual.exportedAt);
    assert.deepEqual(actual, { ...expected.value, exportedAt: actual.exportedAt });
  }
  symlinkSync('private.json', join(repo, '../link'));
  for (const file of ['../private.json', '../link', '']) {
    const result = await execute('export', '--out', file);
    assert.notEqual(result.exit, 0);
    if (!file) assert.match(result.stderr, /file name/);
    assert.ok(!result.stdout.includes(secondName));
  }
});

test('only a person with owner access can export or forget', async (t) => {
  const { secondExecute, execute, secondName, env, repo } = await room(t);
  for (const args of [
    ['export', '--out', '../denied.json'],
    ['forget', secondName, '--yes'],
  ]) {
    const denied = await secondExecute(...args, '--json');
    assert.equal(JSON.parse(denied.stdout).code, 'roleDenied');
    for (const key of ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID']) {
      env[key] = 's_synthetic';
      const agent = await execute(...args, '--json');
      delete env[key];
      assert.equal(JSON.parse(agent.stdout).params?.reason, 'person-only');
    }
  }
  assert.ok(!existsSync(join(repo, '../denied.json')));
});

test('forget requires explicit confirmation before deleting by name or id', async (t) => {
  const { execute, env, repo, secondName, secondMemberId, secondExecute } = await room(t);
  const terminal = (answer: string, ...args: string[]) =>
    run(['forget', secondName, ...args], {
      cwd: repo,
      env,
      ask: async (question) => {
        assert.ok(!args.includes('--json'));
        assert.ok(question.includes(secondName) && question.includes(secondMemberId));
        return answer;
      },
      stdout: () => {},
      stderr: () => {},
    });
  assert.match((await execute('forget', '--yes')).stderr, /member name or id/);
  assert.notEqual((await execute('forget', 'absent', '--yes')).exit, 0);
  assert.match((await execute('forget', secondName)).stderr, /--yes/);
  assert.notEqual(await terminal('yes', '--json'), 0);
  assert.equal(await terminal('no'), 0);
  assert.equal(await terminal(''), 0);
  const result = await execute('forget', secondMemberId, '--yes', '--json');
  assert.equal(result.exit, 0);
  assert.deepEqual(JSON.parse(result.stdout), { forgotten: true, memberId: secondMemberId });
  assert.notEqual((await secondExecute('status')).exit, 0);
  assert.notEqual((await execute('forget', secondMemberId, '--yes')).exit, 0);
});

test('terminal confirmation forgets the member and the last owner is protected', async (t) => {
  const { execute, repo, env, memberId, secondName, secondMemberId, client } = await room(t);
  assert.notEqual((await execute('forget', memberId, '--yes')).exit, 0);
  assert.equal(
    await run(['forget', secondName], {
      cwd: repo,
      env,
      ask: async () => 'yes',
      stdout: () => {},
      stderr: () => {},
    }),
    0,
  );
  const members = await client.call('GET /v1/members');
  assert.ok(members.ok);
  assert.equal(members.value.items.find((m) => m.id === secondMemberId)?.state, 'forgotten');
});

async function ownerStub(t: import('node:test').TestContext) {
  const box = sandbox();
  t.after(box.remove);
  const stub = await startStub();
  t.after(stub.close);
  assert.ok(
    saveConnection(
      box.repo,
      {
        serverUrl: stub.url,
        token: TOKEN,
        room: { id: 'r', name: 'sample' },
        member: { id: 'm', name: 'member-one' },
        expiresAt: null,
      },
      { env: box.env, platform: process.platform },
    ).ok,
  );
  const invoke = (...args: string[]) =>
    run(args, {
      cwd: box.repo,
      env: box.env,
      ask: null,
      stdout: () => {},
      stderr: () => {},
    });
  return { box, stub, invoke };
}

test('export accepts more than 4 MiB over loopback with a two-minute timeout', async (t) => {
  const { box, stub, invoke } = await ownerStub(t);
  const body = { format: 'koalacode-export-1', events: Array(8192).fill('x'.repeat(512)) };
  stub.replies.set('GET /v1/export', { body });
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const file = join(box.root, 'large.json');
  assert.equal(await invoke('export', '--out', file), 0);
  assert.ok(timeout.mock.calls.some(({ arguments: args }) => args[0] === 120_000));
  assert.ok(statSync(file).size > 4 * 1024 * 1024);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), body);
});

test('export writes nothing above the byte limit and accepts the exact limit', async (t) => {
  const { box, stub } = await ownerStub(t);
  const body = { format: 'koalacode-export-1', events: ['private-🌱'] };
  stub.replies.set('GET /v1/export', { body });
  const bytes = Buffer.byteLength(JSON.stringify(body));
  const file = join(box.root, 'limited.json');
  let output = '';
  const invoke = (cap: number) =>
    run(
      ['export', '--out', file],
      {
        cwd: box.repo,
        env: box.env,
        ask: null,
        timeoutMs: 30_000,
        stdout: (text) => {
          output += text;
        },
        stderr: (text) => {
          output += text;
        },
      },
      [{ ...exportCommand, run: (context) => exportCommand.run(context, cap) }],
    );
  assert.equal(await invoke(bytes - 1), EXIT.refused);
  assert.match(output, /room's export is larger than 128 MiB. Nothing was written/);
  assert.match(output, /server operator.*back up/);
  assert.doesNotMatch(output, /private-🌱/);
  assert.ok(!existsSync(file));
  assert.equal(await invoke(bytes), EXIT.ok);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), body);
});

test('unknown exports and ambiguous or unsafe member replies are refused', async (t) => {
  const { stub, invoke } = await ownerStub(t);
  stub.replies.set('GET /v1/export', { body: { format: 'unknown' } });
  assert.notEqual(await invoke('export', '--out', '../unknown.json'), 0);
  const member = { id: 'm_target', name: 'target', state: 'active' };
  for (const items of [
    [member, { ...member, id: 'm_other' }],
    [{ ...member, state: 'forgotten' }],
    [{ ...member, name: 'unsafe\n' }],
    [{ ...member, id: 'bad id' }],
  ]) {
    stub.replies.set('GET /v1/members', { body: { items } });
    assert.equal(
      await invoke(
        'forget',
        items.length > 1 || items[0]?.id === 'bad id' ? 'target' : 'm_target',
        '--yes',
      ),
      EXIT.usage,
    );
  }
  assert.ok(stub.seen.every((request) => request.endpoint.startsWith('GET ')));
});
