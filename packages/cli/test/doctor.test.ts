/**
 * KC-232. Exercise the doctor command and room checks.
 * Purity: I/O. Reads only synthetic config, installed packages and a loopback server.
 */
import assert from 'node:assert/strict';
import { chmodSync, linkSync, statSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { run } from '../src/cli.ts';
import { loadRoom, saveConnection } from '../src/config/index.ts';
import type { Check } from '../src/doctor.ts';
import { EXIT } from '../src/errors.ts';
import { sandbox, TOKEN } from './sandbox.ts';
import { startStub } from './stub-server.ts';

async function fixture(t: TestContext, keychain = false) {
  const deadlines: number[] = [];
  let expireAt = 0;
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    deadlines.push(ms);
    return deadlines.length === expireAt
      ? AbortSignal.abort(new DOMException('Deadline reached', 'TimeoutError'))
      : new AbortController().signal;
  });
  const box = sandbox(keychain ? ['secret-tool'] : []);
  t.after(box.remove);
  const server = await startStub();
  t.after(server.close);
  const system = { platform: 'linux' as const, env: box.env };
  symlinkSync(new URL('../src/main.ts', import.meta.url), join(box.bin, 'koala'));
  const saved = saveConnection(
    box.repo,
    {
      serverUrl: server.url,
      token: TOKEN,
      room: { id: 'r', name: 'Room' },
      member: { id: 'm', name: 'Sam' },
      expiresAt: null,
    },
    system,
  );
  assert.ok(saved.ok);
  const room = loadRoom(box.repo, system);
  assert.ok(room.ok);
  async function doctor(...args: string[]) {
    let output = '';
    const exit = await run(['doctor', ...args], {
      env: box.env,
      cwd: box.repo,
      ask: null,
      timeoutMs: 0,
      stdout: (text) => {
        output += text;
      },
      stderr: (text) => {
        output += text;
      },
    });
    assert.ok(!output.includes(TOKEN));
    const checks = args.includes('--json')
      ? (JSON.parse(output) as { checks: Check[] }).checks
      : [];
    return { exit, output, check: (step: string) => checks.find((c) => c.step === step) };
  }
  return {
    doctor,
    box,
    server,
    path: room.value.place.tokenFile,
    deadlines,
    expire(request: number) {
      expireAt = request;
    },
  };
}

test('doctor reports the authenticated room failMode and keeps health public', async (t) => {
  const { doctor, server, box } = await fixture(t);
  box.env['CLAUDE_CODE_SESSION_ID'] = 's_test';
  const result = await doctor('--json');
  assert.equal(result.exit, EXIT.ok, result.output);
  assert.equal(result.check('failMode')?.value, 'open-reads');
  assert.deepEqual(
    server.seen.map((r) => r.endpoint),
    ['GET /v1/health', 'GET /v1/status'],
  );
  assert.equal(server.seen[0]?.headers.authorization, undefined);
  assert.equal(server.seen[1]?.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(server.seen[1]?.headers['koala-session'], 's_test');
  server.replies.set('GET /v1/status', { body: { failMode: TOKEN } });
  const invalid = await doctor('--json');
  assert.equal(invalid.check('failMode')?.result, 'failed');
  assert.equal(invalid.exit, EXIT.notSetUp);
});

test('health times out at 800 ms and incompatible versions stop authenticated calls', async (t) => {
  const { doctor, server, expire, deadlines } = await fixture(t);
  const body = { status: 'ok', apiVersion: '1.0', roomReady: true, serverVersion: '0.1.0' };
  expire(1);
  const slow = await doctor('--json');
  assert.deepEqual(deadlines, [800]);
  assert.equal(slow.exit, EXIT.unreachable, slow.output);
  assert.equal(slow.check('health')?.result, 'failed');
  assert.match(slow.check('failMode')?.message ?? '', /health check/);
  server.replies.set('GET /v1/health', { body: { ...body, apiVersion: '2.0' } });
  const skew = await doctor();
  assert.equal(skew.exit, EXIT.notSetUp);
  assert.match(skew.output, /incompatible API version 2.0\. Update koala/);
  assert.deepEqual(
    server.seen.map((r) => r.endpoint),
    ['GET /v1/health'],
  );
});

test('permissions change only with --fix and never through links', async (t) => {
  const { doctor, path, box } = await fixture(t);
  const mode = () => statSync(path).mode & 0o777;
  chmodSync(path, 0o644);
  const unsafe = await doctor();
  assert.equal(unsafe.exit, EXIT.notSetUp);
  assert.match(unsafe.output, /no usable token file/);
  assert.match(unsafe.output, /koala doctor --fix/);
  assert.equal(mode(), 0o644);
  assert.equal((await doctor('--fix', '--json')).exit, EXIT.ok);
  assert.equal(mode(), 0o600);
  const other = join(box.home, 'outside');
  linkSync(path, other);
  chmodSync(path, 0o644);
  assert.equal((await doctor('--fix')).exit, EXIT.notSetUp);
  unlinkSync(path);
  symlinkSync(other, path);
  assert.equal((await doctor('--fix')).exit, EXIT.notSetUp);
  assert.equal(mode(), 0o644);
});

test('keychain connections still check health without touching the keychain', async (t) => {
  const { box, server, doctor } = await fixture(t, true);
  const before = box.calls();
  const result = await doctor('--fix', '--json');
  assert.equal(result.check('permissions')?.result, 'not_applicable');
  assert.equal(result.check('failMode')?.result, 'not_run');
  assert.match(result.output, /Not checked, because doctor does not open the keychain/);
  assert.deepEqual(
    server.seen.map((r) => r.endpoint),
    ['GET /v1/health'],
  );
  assert.deepEqual(box.calls(), before);
});

test('Claude Code package presence and unchecked hook registration appear in text and JSON', async (t) => {
  const { doctor, box } = await fixture(t);
  symlinkSync(process.execPath, join(box.bin, 'claude'));
  symlinkSync(process.execPath, join(box.bin, 'codex'));
  const json = await doctor('--json');
  const registration = json.check('claude-code hook registration');
  assert.equal(registration?.result, 'not_run');
  assert.match(registration.message, /not checked because/);
  assert.ok(registration.next);
  assert.match(json.check('claude-code adapter')?.message ?? '', /package is present/);
  // Issue #144. The Codex adapter is checked like Claude Code's, and its hook is not dry-run.
  assert.equal(json.check('codex adapter')?.result, 'passed');
  assert.match(json.check('codex adapter')?.message ?? '', /Codex adapter package is present/);
  assert.equal(json.check('codex hook')?.result, 'not_run');
  const { output } = await doctor();
  assert.match(output, /Claude Code adapter package is present/);
  assert.doesNotMatch(output, /Claude Code adapter .*installed/);
  assert.ok(output.includes(registration.message));
  assert.ok(output.includes(registration.next));
  assert.match(output, /The Codex hook was not tested/);
  assert.doesNotMatch(output, /no Codex adapter/);
});

test('status times out even when health succeeds', async (t) => {
  const { doctor, expire, deadlines } = await fixture(t);
  expire(2);
  const result = await doctor('--json');
  assert.deepEqual(deadlines, [800, 800]);
  assert.equal(result.check('health')?.result, 'passed');
  assert.equal(result.check('failMode')?.result, 'failed');
  assert.equal(result.exit, EXIT.unreachable);
});

test('status refusal carries the room message and next step', async (t) => {
  const { doctor, server } = await fixture(t);
  const error = {
    code: 'roleDenied',
    params: {},
    message: 'Status is restricted.',
    next: 'Ask the owner for access.',
  };
  server.replies.set('GET /v1/status', { status: 403, body: { error } });
  const result = await doctor('--json');
  assert.equal(result.exit, EXIT.refused);
  assert.equal(result.check('failMode')?.message, error.message);
  assert.equal(result.check('failMode')?.next, error.next);
  assert.ok((await doctor()).output.includes(`${error.message} ${error.next}`));
});

test('a different token file owner prevents repair and status', async (t) => {
  const { doctor, server, path } = await fixture(t);
  chmodSync(path, 0o644);
  const other = statSync(path).uid + 1;
  t.mock.method(process as { getuid: () => number }, 'getuid', () => other);
  const result = await doctor('--fix', '--json');
  assert.equal(result.check('permissions')?.result, 'failed');
  assert.equal(statSync(path).mode & 0o777, 0o644);
  assert.deepEqual(
    server.seen.map((r) => r.endpoint),
    ['GET /v1/health'],
  );
});

test('roomReady false stops status', async (t) => {
  const { doctor, server } = await fixture(t);
  server.replies.set('GET /v1/health', {
    body: { status: 'ok', apiVersion: '1.0', serverVersion: '0.1.0', roomReady: false },
  });
  const result = await doctor('--json');
  assert.equal(result.exit, EXIT.notSetUp);
  assert.equal(result.check('health')?.result, 'failed');
  assert.equal(result.check('failMode')?.result, 'not_run');
  assert.equal(server.seen.length, 1);
});

test('--reinstall without --fix is a usage error', async (t) => {
  const { doctor, server } = await fixture(t);
  const result = await doctor('--reinstall');
  assert.equal(result.exit, EXIT.usage);
  assert.match(result.output, /Use --reinstall with --fix/);
  assert.equal(server.seen.length, 0);
});
