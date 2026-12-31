/**
 * KC-243. `koala watch` against the stub room on loopback. The notifier is injected, or is the real
 * one running fake `osascript` and `notify-send` scripts, so no test reaches the system's tool.
 *
 * Purity: I/O. A loopback stub server, temporary folders, and one child process of the CLI.
 * Reads: synthetic room replies only. All data is made up.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXAMPLES } from '../../core/test/api-examples.ts';
import { run } from '../src/cli.ts';
import { saveConnection } from '../src/config/index.ts';
import {
  defaultSleep,
  type Notice,
  systemNotifier,
  type WatchOptions,
  watchCommand,
} from '../src/watch.ts';
import { sandbox, TOKEN } from './sandbox.ts';
import { startStub } from './stub-server.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const STATUS = EXAMPLES['GET /v1/status'].response;
const [OWN] = STATUS.approvals;
const [HANDOFF] = EXAMPLES['GET /v1/handoffs'].response.items;
assert.ok(OWN && HANDOFF);

/** An approval that ana asked for, which sam (the stub's `me`) may decide. */
const fromAna = (id: string) => ({ ...OWN, id, onBehalfOf: 'human:m_ana' as const });

async function setup(t: TestContext) {
  const box = sandbox();
  t.after(box.remove);
  const stub = await startStub();
  t.after(stub.close);
  const saved = saveConnection(
    box.repo,
    {
      serverUrl: stub.url,
      token: TOKEN,
      room: { id: 'r_1', name: 'Harbour app' },
      member: { id: 'm_sam', name: 'sam' },
      expiresAt: null,
    },
    { platform: process.platform, env: box.env },
  );
  assert.ok(saved.ok);

  const notices: Notice[] = [];
  const sleeps: number[] = [];
  async function watch(args: string[], options: WatchOptions = {}) {
    let stdout = '';
    let stderr = '';
    const exit = await run(
      ['watch', ...args],
      {
        cwd: box.repo,
        env: box.env,
        ask: null,
        stdout: (text) => {
          stdout += text;
        },
        stderr: (text) => {
          stderr += text;
        },
      },
      [
        watchCommand({
          notifier: async (notice) => {
            notices.push(notice);
            return 'shown';
          },
          sleep: async (ms) => {
            sleeps.push(ms);
          },
          maxPolls: 3,
          ...options,
        }),
      ],
    );
    return { exit, stdout, stderr };
  }
  return { box, stub, notices, sleeps, watch };
}

test('an approval and a handoff addressed to you are each shown once', async (t) => {
  const { stub, notices, sleeps, watch } = await setup(t);
  stub.replies.set('GET /v1/status', {
    body: { ...STATUS, approvals: [fromAna('a_2'), OWN], openHandoffs: 1 },
  });
  stub.replies.set('GET /v1/handoffs', {
    body: {
      items: [HANDOFF, { ...HANDOFF, id: 'h_2', to: { memberId: 'm_ana', client: null } }],
      nextCursor: null,
    },
  });
  const { exit, stdout } = await watch([]);
  assert.equal(exit, 0, stdout);
  assert.deepEqual(
    notices.map(({ kind, id }) => `${kind}:${id}`),
    ['approval:a_2', 'handoff:h_1'],
  );
  assert.match(
    notices[0]?.body ?? '',
    /^Asked by ana: run recursive-delete build\. .*koala approve a_2/,
  );
  assert.match(notices[1]?.body ?? '', /^From sam: Handle two bookings.*koala handoff accept h_1/);
  assert.deepEqual(sleeps, [30000, 30000]);
  assert.equal(stub.seen.filter((s) => s.endpoint === 'GET /v1/status').length, 3);
  // Watching only reads: nothing it sends can change the room or start a turn.
  assert.ok(
    stub.seen.every((s) => s.endpoint.startsWith('GET ')),
    JSON.stringify(stub.seen),
  );
  const handoffs = stub.seen.find((s) => s.endpoint === 'GET /v1/handoffs');
  assert.equal(handoffs?.path, '/v1/handoffs?state=open&to=me');
});

test('your own request and handoffs to others are not shown, unless you are alone', async (t) => {
  const { stub, notices, watch } = await setup(t);
  stub.replies.set('GET /v1/status', { body: { ...STATUS, approvals: [OWN], openHandoffs: 1 } });
  stub.replies.set('GET /v1/handoffs', {
    body: { items: [{ ...HANDOFF, to: { memberId: 'm_ana', client: null } }], nextCursor: null },
  });
  assert.equal((await watch([])).exit, 0);
  assert.deepEqual(notices, []);

  // The one active member decides their own requests, so they are told about them.
  const alone = STATUS.members.filter(({ id }) => id === 'm_sam');
  stub.replies.set('GET /v1/status', { body: { ...STATUS, members: alone, openHandoffs: 0 } });
  assert.equal((await watch([])).exit, 0);
  assert.deepEqual(
    notices.map(({ id }) => id),
    ['a_1'],
  );
});

test('the cursor shows only what is new on later reads', async (t) => {
  const { stub, notices, watch } = await setup(t);
  stub.replies.set('GET /v1/status', { body: { ...STATUS, approvals: [fromAna('a_2')] } });
  const later = { ...STATUS, approvals: [fromAna('a_3'), fromAna('a_2')] };
  await watch(['--interval', '7'], {
    sleep: async () => {
      stub.replies.set('GET /v1/status', { body: later });
    },
  });
  assert.deepEqual(
    notices.map(({ id }) => id),
    ['a_2', 'a_3'],
  );
});

test('a flood of new items shows a few and counts the rest', async (t) => {
  const { stub, notices, watch } = await setup(t);
  const many = Array.from({ length: 8 }, (_, n) => fromAna(`a_${n + 10}`));
  stub.replies.set('GET /v1/status', { body: { ...STATUS, approvals: many } });
  await watch([], { maxPolls: 1 });
  assert.equal(notices.length, 6);
  assert.match(notices[5]?.body ?? '', /^3 more approvals or handoffs/);
});

test('--interval sets the wait between reads, within its bounds', async (t) => {
  const { sleeps, watch, stub } = await setup(t);
  assert.equal((await watch(['--interval', '7'])).exit, 0);
  assert.deepEqual(sleeps, [7000, 7000]);
  const before = stub.seen.length;
  for (const bad of ['4', '3601', '1.5', 'ten', '07']) {
    const { exit, stderr } = await watch(['--interval', bad]);
    assert.equal(exit, 2, bad);
    assert.match(stderr, /--interval/);
  }
  assert.equal(stub.seen.length, before);
});

test('--print, or a notifier that fails, prints to the terminal instead', async (t) => {
  const { stub, notices, watch } = await setup(t);
  stub.replies.set('GET /v1/status', { body: { ...STATUS, approvals: [fromAna('a_2')] } });
  const printed = await watch(['--print']);
  assert.equal(notices.length, 0);
  assert.match(printed.stdout, /^koalacode: approval waiting: Asked by ana: .*a_2\.\n/);

  const json = await watch(['--print', '--json']);
  const [line] = json.stdout.split('\n');
  assert.deepEqual(JSON.parse(line ?? ''), {
    kind: 'approval',
    id: 'a_2',
    title: 'koalacode: approval waiting',
    body: 'Asked by ana: run recursive-delete build. Run koala approve a_2 or koala deny a_2.',
  });

  const failing = await watch([], { notifier: async () => 'failed' });
  assert.match(failing.stdout, /koalacode: approval waiting: Asked by ana/);
  assert.doesNotMatch(failing.stderr, /No desktop notification tool/);

  // No tool on the PATH: the real notifier says so, and the notice is printed.
  const none = mkdtempSync(join(tmpdir(), 'koala-watch-'));
  t.after(() => rmSync(none, { recursive: true, force: true }));
  stub.replies.set('GET /v1/status', {
    body: { ...STATUS, approvals: [fromAna('a_2'), fromAna('a_3')] },
  });
  for (const platform of ['darwin', 'linux'] as const) {
    const notifier = systemNotifier(platform, { PATH: none });
    assert.ok(notifier);
    const missing = await watch([], { notifier });
    assert.equal(missing.stdout.match(/approval waiting: Asked by ana/g)?.length, 2, platform);
    // Said once, not once per notice.
    assert.equal(missing.stderr.match(/No desktop notification tool was found/g)?.length, 1);
  }
  assert.equal(systemNotifier('win32', {}), null);
});

test('hostile room text reaches the notifier as one clean argument, never through a shell', async (t) => {
  const { stub, watch } = await setup(t);
  const bin = mkdtempSync(join(tmpdir(), 'koala-watch-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const log = join(bin, 'args.log');
  const pwned = join(bin, 'pwned');
  // Writes each argument followed by a NUL, so the test sees exactly what the tool was given.
  const fake = `#!/bin/sh\nfor a in "$@"; do printf '%s\\000' "$a"; done >> '${log}'\nprintf '\\n\\000' >> '${log}'\n`;
  for (const tool of ['osascript', 'notify-send']) {
    writeFileSync(join(bin, tool), fake);
    chmodSync(join(bin, tool), 0o755);
  }
  const hostile = [
    '\u001b]0;t\u0007\u001b[31mred\u009b\u202eevil\u200b',
    'line one\nline two\r\n\tthree <b>b</b> & <a href="x">',
    `$(touch ${pwned})\`touch ${pwned}\`; touch ${pwned}`,
    `" & (do shell script "touch ${pwned}") & "`,
    'x'.repeat(5000),
  ].join(' ');
  stub.replies.set('GET /v1/status', { body: { ...STATUS, openHandoffs: 1 } });
  stub.replies.set('GET /v1/handoffs', {
    body: { items: [{ ...HANDOFF, remaining: hostile }], nextCursor: null },
  });

  const calls = (): string[][] =>
    readFileSync(log, 'utf8')
      .split('\n\0')
      .filter(Boolean)
      .map((call) => call.split('\0').filter((_, i, all) => i < all.length - 1));
  for (const platform of ['darwin', 'linux'] as const) {
    rmSync(log, { force: true });
    const notifier = systemNotifier(platform, { PATH: bin });
    assert.ok(notifier);
    const { exit, stdout } = await watch([], { notifier });
    assert.equal(exit, 0);
    assert.equal(stdout.includes('koalacode:'), false, 'shown, not printed');
    const [call, ...rest] = calls();
    assert.deepEqual(rest, [], 'shown once');
    assert.ok(call);
    const [title, body] = call.slice(-2);
    assert.equal(title, 'koalacode: handoff for you');
    assert.ok(body);
    if (platform === 'darwin') {
      assert.deepEqual(call.slice(0, -2), [
        '-e',
        'on run argv',
        '-e',
        'display notification (item 2 of argv) with title (item 1 of argv)',
        '-e',
        'end run',
      ]);
    } else {
      assert.deepEqual(call.slice(0, -2), ['--app-name=koalacode', '--']);
      assert.ok(!/<|>/.test(body), body);
      assert.match(body, /&lt;b&gt;b&lt;\/b&gt; &amp; &lt;a href/);
    }
    assert.ok(body.startsWith('From sam: ]0;t[31mredevil line one'), body);
    assert.ok(body.includes('$(touch '), body);
    assert.match(body, /Run koala handoff accept h_1\.$/);
    assert.ok(![...body].some((c) => /[\p{C}\n\r\t]/u.test(c)), JSON.stringify(body));
    assert.match(body, /line one line two three/);
    assert.ok([...body].length <= (platform === 'linux' ? 400 : 240), String(body.length));
    assert.ok(body.includes('…'));
    assert.equal(existsSync(pwned), false);
  }
});

test('a rate limit is honoured: the next read waits for Retry-After', async (t) => {
  const { stub, sleeps, watch } = await setup(t);
  const limited = (params: object) => ({
    status: 429,
    headers: { 'Retry-After': '120' },
    body: { error: { code: 'rateLimited', params, message: 'Slow down.', next: 'Wait.' } },
  });
  stub.replies.set('GET /v1/status', limited({ retryAfterSeconds: 120 }));
  assert.equal((await watch([], { maxPolls: 2 })).exit, 0);
  assert.deepEqual(sleeps, [120000]);
  // A wait shorter than the interval does not make reads faster.
  stub.replies.set('GET /v1/status', limited({ retryAfterSeconds: 1 }));
  await watch([], { maxPolls: 2 });
  // Without a usable wait, back off to twice the interval.
  stub.replies.set('GET /v1/status', limited({ retryAfterSeconds: 'soon' }));
  await watch([], { maxPolls: 2 });
  // The room cannot make us wait for more than an hour.
  stub.replies.set('GET /v1/status', limited({ retryAfterSeconds: 1e9 }));
  await watch([], { maxPolls: 2 });
  assert.deepEqual(sleeps, [120000, 30000, 60000, 3600000]);
});

test('an unreachable room is retried with growing waits; a refusal ends the watch', async (t) => {
  const { stub, sleeps, watch } = await setup(t);
  stub.replies.set('GET /v1/status', { status: 500, body: 'not json' });
  const unreachable = await watch([], { maxPolls: 6 });
  assert.equal(unreachable.exit, 0);
  // Never more than 5 minutes, well inside the 30 minutes a handoff's leases stay pending.
  assert.deepEqual(sleeps, [60000, 120000, 240000, 300000, 300000]);
  assert.equal(unreachable.stderr.match(/cannot be reached/g)?.length, 1);
  assert.doesNotMatch(unreachable.stderr, /reachable again/);

  // Once the room answers, the waits start again from the interval.
  sleeps.length = 0;
  const down = { status: 500, body: 'not json' };
  const replies = [{ body: STATUS }, { body: STATUS }, down];
  const recovered = await watch([], {
    maxPolls: 5,
    sleep: async (ms) => {
      sleeps.push(ms);
      const next = replies.shift();
      if (next) stub.replies.set('GET /v1/status', next);
    },
  });
  assert.deepEqual(sleeps, [60000, 30000, 30000, 60000]);
  assert.equal(recovered.stderr.match(/The room is reachable again\./g)?.length, 1);
  assert.equal(recovered.stderr.match(/cannot be reached/g)?.length, 2);

  const refusal = {
    error: { code: 'tokenInvalid', params: { reason: 'revoked' }, message: 'No.', next: 'Rejoin.' },
  };
  stub.replies.set('GET /v1/status', { status: 401, body: refusal });
  const ended = await watch([]);
  assert.equal(ended.exit, 4);
  assert.match(ended.stderr, /No\.\nRejoin\./);
});

test('a failed handoffs read leaves the approval for the next complete read', async (t) => {
  const { stub, notices, watch } = await setup(t);
  stub.replies.set('GET /v1/status', {
    body: { ...STATUS, approvals: [fromAna('a_retry')], openHandoffs: 1 },
  });
  stub.replies.set('GET /v1/handoffs', { status: 500, body: 'not json' });
  const result = await watch([], {
    sleep: async () => {
      stub.replies.set('GET /v1/handoffs', {
        body: { ...EXAMPLES['GET /v1/handoffs'].response, items: [] },
      });
    },
  });
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stderr, /cannot be reached/);
  assert.deepEqual(
    notices.map(({ id }) => id),
    ['a_retry'],
  );
});

test('agent sessions are refused before anything is read', async (t) => {
  const { box, stub, watch } = await setup(t);
  for (const key of ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID']) {
    box.env[key] = 'session';
    const { exit, stdout } = await watch(['--json']);
    assert.equal(exit, 1);
    assert.deepEqual(JSON.parse(stdout).params, { reason: 'person-only' });
    delete box.env[key];
  }
  assert.deepEqual(stub.seen, []);
});

test('stopping ends the watch cleanly, and lets go of the stop signal', async (t) => {
  const { watch } = await setup(t);
  const controller = new AbortController();
  let disposed = false;
  const { exit, stdout } = await watch([], {
    maxPolls: undefined,
    stop: () => ({ signal: controller.signal, dispose: () => (disposed = true) }),
    sleep: async () => controller.abort(),
  });
  assert.equal(exit, 0);
  assert.equal(stdout, 'Stopped watching.\n');
  assert.ok(disposed);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  test(`${signal} ends the real command with exit code 0`, { timeout: 20000 }, async (t) => {
    const { box, stub } = await setup(t);
    stub.replies.set('GET /v1/status', { body: { ...STATUS, approvals: [fromAna('a_2')] } });
    const child = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', MAIN, 'watch', '--print', '--interval', '5'],
      { cwd: box.repo, env: box.env },
    );
    t.after(() => child.kill('SIGKILL'));
    let stdout = '';
    const shown = new Promise<void>((resolve) => {
      child.stdout.on('data', (data) => {
        stdout += data;
        if (stdout.includes('approval waiting')) resolve();
      });
    });
    const closed = new Promise<number | null>((resolve) => child.on('close', resolve));
    await Promise.race([shown, closed]);
    child.kill(signal);
    assert.equal(await closed, 0, stdout);
    assert.match(stdout, /Stopped watching\.\n$/);
  });
}

/** A temporary folder of fake programs, each a shell script. */
function fakeBin(t: TestContext, programs: Record<string, string>) {
  const bin = mkdtempSync(join(tmpdir(), 'koala-watch-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  for (const [name, script] of Object.entries(programs)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}

const NOTICE: Notice = { kind: 'approval', id: 'a_1', title: 'koalacode: t', body: 'b' };

test('a notifier in the current folder is never run, whatever PATH says', async (t) => {
  const marker = join(mkdtempSync(join(tmpdir(), 'koala-watch-')), 'ran');
  const repo = fakeBin(t, {
    osascript: `/usr/bin/touch '${marker}'`,
    'notify-send': `/usr/bin/touch '${marker}'`,
  });
  const empty = fakeBin(t, {});
  const before = process.cwd();
  process.chdir(repo);
  t.after(() => process.chdir(before));
  for (const PATH of ['.', '', `${empty}:`, `:${empty}`, `.:${empty}`, `${empty}::`]) {
    for (const platform of ['darwin', 'linux'] as const) {
      const notifier = systemNotifier(platform, { PATH });
      assert.ok(notifier);
      assert.equal(await notifier(NOTICE, new AbortController().signal), 'missing', PATH);
    }
  }
  assert.equal(existsSync(marker), false);
  // The same program on an absolute entry does run.
  const notifier = systemNotifier('linux', { PATH: `.:${repo}` });
  assert.equal(await notifier?.(NOTICE, new AbortController().signal), 'shown');
  assert.equal(existsSync(marker), true);
});

test('a notifier that hangs is stopped by its timeout, and by the end of the watch', async (t) => {
  const pid = join(fakeBin(t, {}), 'pid');
  const bin = fakeBin(t, {
    osascript: `trap '' TERM\necho $$ > '${pid}'\nexec /bin/sleep 5`,
    'notify-send': `trap '' TERM\necho $$ > '${pid}'\nexec /bin/sleep 5`,
  });
  const started = Date.now();
  const timed = systemNotifier('darwin', { PATH: bin }, 50);
  assert.equal(await timed?.(NOTICE, new AbortController().signal), 'failed');
  assert.ok(Date.now() - started < 2000, 'the timeout stopped it');

  rmSync(pid, { force: true });
  const stop = new AbortController();
  const waiting = systemNotifier('linux', { PATH: bin }, 20000)?.(NOTICE, stop.signal);
  while (!existsSync(pid) || readFileSync(pid, 'utf8') === '') {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const child = Number(readFileSync(pid, 'utf8'));
  const aborted = Date.now();
  stop.abort();
  assert.equal(await waiting, 'failed');
  assert.ok(Date.now() - aborted < 2000, 'stopping the watch stopped it');
  // The kill was sent; give the system a moment to remove the process.
  const gone = () => {
    try {
      process.kill(child, 0);
      return false;
    } catch {
      return true;
    }
  };
  for (let n = 0; n < 100 && !gone(); n++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(gone(), 'the notifier process was stopped');
});

test('the wait between reads ends as soon as the watch is stopped', async () => {
  const stop = new AbortController();
  const started = Date.now();
  setTimeout(() => stop.abort(), 10);
  await defaultSleep(5000, stop.signal);
  assert.ok(Date.now() - started < 1000);
});

test('a private handoff shows who it is from, never its text', async (t) => {
  const { stub, notices, watch } = await setup(t);
  stub.replies.set('GET /v1/status', { body: { ...STATUS, openHandoffs: 1 } });
  stub.replies.set('GET /v1/handoffs', {
    body: {
      items: [{ ...HANDOFF, channel: 'private', remaining: 'secret plan' }],
      nextCursor: null,
    },
  });
  await watch([], { maxPolls: 1 });
  assert.equal(notices[0]?.body, 'From sam, private. Run koala handoff accept h_1.');
});

test('a viewer alone in the room is not told about its own requests', async (t) => {
  const { stub, notices, watch } = await setup(t);
  const alone = STATUS.members.filter(({ id }) => id === 'm_sam');
  const me = { ...STATUS.me, role: 'viewer' as const };
  stub.replies.set('GET /v1/status', { body: { ...STATUS, me, members: alone } });
  await watch([], { maxPolls: 1 });
  assert.deepEqual(notices, []);
});

test('printed notices hide anything that looks like a room token', async (t) => {
  const { stub, watch } = await setup(t);
  const secret = `kc_${'q'.repeat(40)}`;
  stub.replies.set('GET /v1/status', { body: { ...STATUS, openHandoffs: 1 } });
  stub.replies.set('GET /v1/handoffs', {
    body: { items: [{ ...HANDOFF, remaining: `use ${secret}` }], nextCursor: null },
  });
  const { stdout } = await watch(['--print'], { maxPolls: 1 });
  assert.match(stdout, /From sam: use kc_\[redacted\]/);
  assert.ok(!stdout.includes('qqqq'), stdout);
});

test('koala help lists watch and its flags', async () => {
  let stdout = '';
  const io = { cwd: '.', env: {}, ask: null, stderr: () => {} };
  await run(['help'], { ...io, stdout: (text) => (stdout += text) });
  assert.match(stdout, /^ {2}watch +Show a desktop notification/m);
  stdout = '';
  await run(['help', 'watch'], { ...io, stdout: (text) => (stdout += text) });
  assert.match(stdout, /--interval <value> +Seconds between reads/);
  assert.match(stdout, /--print +Print notifications here instead\./);
});
