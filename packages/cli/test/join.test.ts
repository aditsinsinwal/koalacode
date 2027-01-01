/**
 * KC-231. KC-291. KC-294. KC-297. `koala join` and `koala uninstall`, against the stub server.
 *
 * Purity: I/O. A temporary HOME, fake keychain and `claude` tools, and loopback only.
 * Reads: only its fixtures.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import { type Io, run } from '../src/cli.ts';
import { loadConnection } from '../src/config/index.ts';
import { parseInvite } from '../src/invite.ts';
import { detectSession } from '../src/session.ts';
import { fakeClaude } from './fake-claude.ts';
import { fakeCodex } from './fake-codex.ts';
import { sandbox, TOKEN } from './sandbox.ts';
import { startStub } from './stub-server.ts';

// Nothing here may depend on how busy the machine is: no connection is reused, and every command
// waits a minute for the stub, which answers at once. One test checks the deadline on purpose.
const stub = await startStub({ keepAlive: false });
after(() => stub.close());
const PATIENT_MS = 60_000;

const SECRET = 'inv_Zebra~canary.1';
const room = { id: 'r_1', name: 'Harbour app' };
const member = { id: 'm_sam', name: 'sam', role: 'contributor' };
const joined = { room, member, token: TOKEN, expiresAt: null };
const link = (code = SECRET) => `${stub.url}/join#${code}`;

let box: ReturnType<typeof sandbox>;
let asked: string[];
beforeEach(() => {
  box = sandbox(['security', 'secret-tool']);
  asked = [];
  stub.seen.length = 0;
  stub.replies.clear();
  stub.usedInvites.clear();
  stub.replies.set('POST /v1/join', { body: joined });
});
afterEach(() => box.remove());

async function koala(argv: string[], more: Partial<Io> = {}) {
  let stdout = '';
  let stderr = '';
  const exit = await run(argv, {
    env: box.env,
    cwd: box.repo,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    ask: null,
    timeoutMs: PATIENT_MS,
    ...more,
  });
  return { exit, stdout, stderr, all: `${stdout}${stderr}${asked.join('')}` };
}

const answering = (reply: string) => async (question: string) => {
  asked.push(question);
  return reply;
};
const connection = () => loadConnection(box.repo, { env: box.env, platform: process.platform });
const noSecrets = (text: string) => {
  assert.ok(!text.includes('Zebra'), 'the invite code was shown');
  assert.ok(!text.includes(TOKEN), 'the token was shown');
};

describe('invite links', () => {
  test('are https, or http to this computer', () => {
    assert.deepEqual(parseInvite('https://room.example/join#abc'), {
      serverUrl: 'https://room.example',
      code: 'abc',
    });
    assert.equal(
      parseInvite('https://h.example:8443/koala/join#a')?.serverUrl,
      'https://h.example:8443/koala',
    );
    for (const host of ['localhost:1', '127.0.0.1', '[::1]:9']) {
      assert.ok(parseInvite(`http://${host}/join#a`), host);
    }
  });

  test('are refused when anything is off', () => {
    for (const bad of [
      'http://room.example/join#a',
      'http://127.0.0.1.example/join#a',
      'http://localhost.example/join#a',
      'https://u:p@room.example/join#a',
      'https://room.example/join',
      'https://room.example/join#',
      'https://room.example/other#a',
      'https://room.example/join?x=1#a',
      'https://room.example?x=1/join#a',
      'https://@room.example/join#a',
      'https://room.example/join#a b',
      'https://room.example/join#a%20',
      ` https://room.example/join#a`,
      `https://room.example/join#${'a'.repeat(257)}`,
      'ftp://room.example/join#a',
      'room.example/join#a',
    ]) {
      assert.equal(parseInvite(bad), undefined, bad);
    }
  });
});

describe('koala join', () => {
  test('shows the changes, asks, then stores the token', async () => {
    const result = await koala(['join', link()], { ask: answering('y') });
    assert.equal(result.exit, 0, result.stderr);
    assert.match(asked[0] ?? '', /koala join will:[\s\S]*account [0-9a-f]{64}[\s\S]*rooms/);
    assert.equal(stub.seen.length, 1);
    assert.deepEqual(stub.seen[0]?.body, { inviteCode: SECRET });
    const headers = stub.seen[0]?.headers ?? {};
    assert.equal(headers['koala-client'], 'cli');
    assert.ok(headers['koala-correlation']);
    assert.equal(headers['authorization'], undefined);
    const saved = connection();
    assert.ok(saved.ok && saved.value.token === TOKEN && saved.value.tokenStore !== 'file');
    assert.match(result.stdout, /Harbour app.*sam \(contributor\)/);
    noSecrets(result.all);
    for (const file of box.written()) noSecrets(file.text);
  });

  test('asks for the link without showing it when it is not given', async () => {
    const hidden: boolean[] = [];
    const replies = [` ${link()} `, 'y'];
    const ask = async (question: string, secret?: boolean) => {
      asked.push(question);
      hidden.push(secret === true);
      return replies.shift() ?? null;
    };
    const result = await koala(['join'], { ask });
    assert.equal(result.exit, 0, result.stderr);
    assert.deepEqual(hidden, [true, false]);
    assert.match(asked[0] ?? '', /Invite link/);
    assert.deepEqual(stub.seen[0]?.body, { inviteCode: SECRET });
    assert.ok(connection().ok);
    noSecrets(result.all);
  });

  test('without the link and without a terminal, says so and sends nothing', async () => {
    for (const argv of [['join'], ['join', '--yes'], ['join', '--json']]) {
      const result = await koala(argv, argv.includes('--json') ? { ask: answering('y') } : {});
      assert.equal(result.exit, 2, argv.join(' '));
      assert.match(result.all, /no terminal to ask for it/, argv.join(' '));
    }
    const empty = await koala(['join'], { ask: answering('') });
    assert.equal(empty.exit, 2);
    assert.match(empty.stderr, /No invite link was given\./);
    assert.equal(stub.seen.length, 0);
  });

  test('sends and stores nothing without consent', async () => {
    const declined = await koala(['join', link()], { ask: answering('') });
    assert.equal(declined.exit, 0);
    const silent = await koala(['join', link()]);
    assert.equal(silent.exit, 2);
    assert.match(silent.stderr, /--yes/);
    assert.equal(stub.seen.length, 0);
    assert.deepEqual(connection(), { ok: false, code: 'notConnected' });
  });

  test('says which clients it found, and that nothing was installed', async () => {
    writeFileSync(join(box.bin, 'claude'), '#!/bin/sh\nexit 1\n');
    chmodSync(join(box.bin, 'claude'), 0o755);
    const result = await koala(['join', link(), '--yes', '--json']);
    const { steps } = JSON.parse(result.stdout) as { steps: { step: string; result: string }[] };
    assert.deepEqual(
      steps.map((s) => [s.step, s.result]),
      [
        ['claude adapter', 'not_run'],
        ['codex adapter', 'not_applicable'],
        ['koala doctor', 'not_run'],
      ],
    );
    noSecrets(result.all);
  });

  test('connects Claude Code with --connect, and only then', async () => {
    const claude = fakeClaude(box);
    const result = await koala(['join', link(), '--yes', '--connect', '--json']);
    assert.equal(result.exit, 0, result.stderr);
    const { steps } = JSON.parse(result.stdout) as { steps: { step: string; result: string }[] };
    assert.deepEqual(steps[0], {
      step: 'claude adapter',
      result: 'passed',
      reason: 'Claude Code loads the koalacode plugin from this checkout.',
    });
    assert.equal(claude.state().plugins.length, 1);
    noSecrets(result.all);
  });

  test('--yes answers only the join: at a terminal it still asks about Claude Code', async () => {
    const claude = fakeClaude(box);
    const result = await koala(['join', link(), '--yes'], { ask: answering('n') });
    assert.equal(result.exit, 0, result.stderr);
    assert.equal(asked.length, 1);
    assert.match(asked[0] ?? '', /Connect Claude Code\?/);
    const made = claude.calls().filter((args) => args.includes('add') || args.includes('install'));
    assert.deepEqual(made, []);
    assert.deepEqual(claude.state().marketplaces, []);
    assert.deepEqual(claude.state().plugins, []);
    assert.ok(connection().ok);
  });

  test('--yes without a terminal and without --connect never starts Claude Code', async () => {
    const claude = fakeClaude(box);
    const result = await koala(['join', link(), '--yes', '--json']);
    assert.equal(result.exit, 0, result.stderr);
    assert.deepEqual(claude.calls(), []);
    const { steps } = JSON.parse(result.stdout) as { steps: { step: string; result: string }[] };
    assert.equal(steps[0]?.result, 'not_run');
  });

  test('asks before connecting Claude Code, and a no changes nothing in it', async () => {
    const claude = fakeClaude(box);
    const replies = ['y', 'n'];
    const ask = async (question: string) => {
      asked.push(question);
      return replies.shift() ?? null;
    };
    const result = await koala(['join', link()], { ask });
    assert.equal(result.exit, 0, result.stderr);
    assert.equal(asked.length, 2);
    assert.match(asked[1] ?? '', /claude plugin marketplace add/);
    assert.match(result.stdout, /claude adapter: not_run\. You chose not to connect it\./);
    assert.equal(claude.state().marketplaces.length, 0);
    assert.ok(connection().ok);
  });

  test('sets up Codex for the project with --connect, without starting it', async () => {
    const codex = fakeCodex(box);
    const result = await koala(['join', link(), '--yes', '--connect', '--json']);
    assert.equal(result.exit, 0, result.stderr);
    const { steps } = JSON.parse(result.stdout) as { steps: { step: string; result: string }[] };
    assert.deepEqual(steps[1], {
      step: 'codex adapter',
      result: 'passed',
      reason: 'Codex is set up for this project.',
    });
    assert.ok(existsSync(join(box.repo, '.codex', 'hooks.json')));
    assert.ok(existsSync(join(box.repo, '.codex', 'config.toml')));
    assert.deepEqual(codex.calls(), []);
    noSecrets(result.all);
  });

  test('asks before setting up Codex, and a no changes nothing', async () => {
    fakeCodex(box);
    const replies = ['y', 'n'];
    const ask = async (question: string) => {
      asked.push(question);
      return replies.shift() ?? null;
    };
    const result = await koala(['join', link()], { ask });
    assert.equal(result.exit, 0, result.stderr);
    assert.equal(asked.length, 2);
    assert.match(asked[1] ?? '', /Set up Codex for this project\?/);
    assert.match(
      result.stdout,
      /codex adapter: not_run\. You chose not to connect it\. Run `koala connect codex`/,
    );
    assert.ok(!existsSync(join(box.repo, '.codex')));
    assert.ok(connection().ok);
  });

  test('joins even when Codex could not be set up, and says why', async () => {
    fakeCodex(box);
    mkdirSync(join(box.root, 'elsewhere'));
    symlinkSync(join(box.root, 'elsewhere'), join(box.repo, '.codex'));
    const result = await koala(['join', link(), '--yes', '--connect', '--json']);
    assert.equal(result.exit, 0, result.stderr);
    const { steps } = JSON.parse(result.stdout) as { steps: Record<string, string>[] };
    const step = steps.find((each) => each['step'] === 'codex adapter');
    assert.equal(step?.['result'], 'failed');
    assert.match(step?.['reason'] ?? '', /is a link or not a folder/);
    assert.ok(connection().ok);
  });

  test('exits with 0 when the join worked and a connect step failed (D-212)', async () => {
    fakeCodex(box);
    mkdirSync(join(box.root, 'elsewhere'));
    symlinkSync(join(box.root, 'elsewhere'), join(box.repo, '.codex'));
    const result = await koala(['join', link(), '--yes', '--connect']);
    assert.equal(result.exit, 0, result.stderr);
    assert.match(result.stdout, /You joined "/);
    assert.match(result.stdout, /codex adapter: failed\. .*is a link or not a folder/);
    assert.ok(connection().ok);
  });

  test('says how to see what is left when Codex is only partly set up', async () => {
    fakeCodex(box);
    mkdirSync(join(box.repo, '.codex'));
    writeFileSync(join(box.repo, '.codex', 'hooks.json'), '{ "hooks": ');
    const result = await koala(['join', link(), '--yes', '--connect', '--json']);
    assert.equal(result.exit, 0, result.stderr);
    const { steps } = JSON.parse(result.stdout) as { steps: Record<string, string>[] };
    const step = steps.find((each) => each['step'] === 'codex adapter');
    assert.equal(step?.['result'], 'failed');
    assert.match(step?.['reason'] ?? '', /Run `koala connect codex` to see what to add by hand\./);
  });

  test('is refused inside an agent session, before anything is sent', async () => {
    for (const marker of [
      { CLAUDECODE: '1' },
      { CLAUDE_CODE_SESSION_ID: 's_1' },
      { CODEX_THREAD_ID: 't' },
      { CODEX_SESSION_ID: '' },
    ]) {
      for (const argv of [
        ['join', link(), '--yes'],
        ['uninstall', '--yes'],
      ]) {
        const result = await koala(argv, { env: { ...box.env, ...marker } });
        assert.equal(result.exit, 1, JSON.stringify(marker));
        assert.match(result.stderr, /Only a person/);
      }
    }
    assert.equal(stub.seen.length, 0);
  });

  test('a Codex shell is never taken for a person or a Claude session', () => {
    for (const env of [
      { CODEX_THREAD_ID: 't' },
      { CODEX_SESSION_ID: 't', CLAUDE_CODE_SESSION_ID: 's_1' },
    ]) {
      assert.deepEqual(detectSession(env), { ok: false, code: 'agentShell' });
    }
  });

  test('never repeats a link, however the command was mistyped', async () => {
    for (const argv of [
      ['join', link(), 'extra'],
      ['join', 'extra', link()],
      ['join', 'extra', SECRET],
      [link()],
      ['help', link()],
      ['uninstall', link()],
      ['join', `http://room.example/join#${SECRET}`],
      ['join', link(), `--${link()}`],
    ]) {
      for (const json of [[], ['--json']]) {
        const result = await koala([...argv, ...json]);
        assert.equal(result.exit, 2, argv.join(' '));
        noSecrets(result.all);
      }
    }
    assert.equal(stub.seen.length, 0);
  });

  test('reports a used invite, without repeating it even if the server does', async () => {
    await koala(['join', link(), '--yes']);
    stub.replies.delete('POST /v1/join');
    await koala(['join', link('once'), '--yes']);
    const used = await koala(['join', link('once'), '--yes']);
    assert.equal(used.exit, 4);
    assert.match(used.stderr, /already used/);
    const error = { code: 'later', params: { a: SECRET }, message: SECRET, next: SECRET };
    stub.replies.set('POST /v1/join', { status: 401, body: { error } });
    const echoed = await koala(['join', link(), '--yes', '--json']);
    assert.equal(echoed.exit, 1);
    noSecrets(echoed.all);
  });

  test('gives up when the room does not answer in time, and stores nothing', async () => {
    // The answer comes far later than the deadline, so the order of the two never depends on load.
    stub.replies.set('POST /v1/join', { body: joined, delayMs: 3_000 });
    const result = await koala(['join', link(), '--yes', '--json'], { timeoutMs: 50 });
    assert.equal(result.exit, 3);
    const error = JSON.parse(result.stdout) as { code: string; params: { reason?: string } };
    assert.deepEqual([error.code, error.params.reason], ['roomUnreachable', 'timeout']);
    assert.deepEqual(connection(), { ok: false, code: 'notConnected' });
    noSecrets(result.all);
  });

  test('stores nothing when the answer is not the contract’s', async () => {
    for (const body of [
      { ...joined, token: 'nope' },
      { ...joined, room: 'r_1' },
      { ...joined, room: null },
      { ...joined, member: { id: 'm', name: 'a\u001bb' } },
      { ...joined, expiresAt: 5 },
    ]) {
      stub.replies.set('POST /v1/join', { body });
      stub.usedInvites.clear();
      const result = await koala(['join', link(), '--yes']);
      assert.equal(result.exit, 1, JSON.stringify(body));
      assert.match(result.stderr, /server's answer/);
      assert.deepEqual(connection(), { ok: false, code: 'notConnected' });
    }
  });

  test('keeps the invite unused when the config folder is read-only', async () => {
    const config = join(box.root, 'config');
    mkdirSync(config, { mode: 0o500 });
    const result = await koala(['join', link(), '--yes']);
    chmodSync(config, 0o700);
    assert.equal(result.exit, 4);
    assert.equal(stub.seen.length, 0);
  });

  test('keeps the invite unused when the token could not be saved', async () => {
    const config = join(box.root, 'config', 'koalacode');
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, 'rooms'), 'in the way');
    const result = await koala(['join', link(), '--yes']);
    assert.equal(result.exit, 4);
    const outside = await koala(['join', link(), '--yes'], { cwd: box.home });
    assert.equal(outside.exit, 4);
    assert.equal(stub.seen.length, 0);
  });
});

describe('koala uninstall', () => {
  test('removes only this repository’s hook state across worktrees and clients', async () => {
    await koala(['join', link(), '--yes']);
    const otherTree = join(box.root, 'worktree');
    box.git(['worktree', 'add', '-q', '--detach', otherTree]);
    const hash = (text: string) => createHash('sha256').update(text).digest('hex');
    const root = hash(realpathSync.native(box.repo));
    const linked = hash(realpathSync.native(otherTree));
    const other = hash('another repository');
    const mine: string[] = [];
    const keep: string[] = [];
    function seed(path: string, files: string[]) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '{}');
      files.push(path);
    }
    for (const store of [
      join(box.home, '.koalacode', 'hooks', 'codex'),
      join(box.home, '.claude', 'plugins', 'data', 'koala-koalacode'),
    ]) {
      const session = join(store, 'sessions', hash('session'));
      const shared = join(session, hash('room'));
      const solo = join(store, 'sessions', hash('solo'));
      seed(join(store, 'rooms', root), mine);
      seed(join(store, 'rooms', other), keep);
      seed(join(shared, 'roots', root, 'session'), mine);
      seed(join(shared, 'roots', linked, 'queue', hash('event')), mine);
      seed(join(shared, 'roots', other, 'session'), keep);
      seed(join(shared, 'started'), keep);
      seed(join(session, hash('other room'), 'roots', other, 'session'), keep);
      seed(join(solo, hash('room'), 'roots', root, 'session'), mine);
      mine.push(solo);
    }
    await koala(['uninstall'], { ask: answering('n') });
    assert.match(asked.at(-1) ?? '', /hook state.*queued unsent events/);
    assert.match(asked.at(-1) ?? '', /Hook state remains.*git worktree remove/);
    assert.match(asked.at(-1) ?? '', /owner runs .koala revoke/);
    for (const file of mine) assert.ok(existsSync(file));
    const result = await koala(['uninstall', '--yes'], { cwd: otherTree });
    assert.equal(result.exit, 0, result.stderr);
    assert.match(result.stdout, /membership.*owner runs .koala revoke/);
    for (const file of mine) assert.ok(!existsSync(file), file);
    for (const file of keep) {
      assert.ok(existsSync(file), file);
      assert.equal(readFileSync(file, 'utf8'), '{}');
    }
  });

  test('signs out without following a linked plugins folder', async () => {
    await koala(['join', link(), '--yes']);
    assert.ok(connection().ok);
    const plugins = join(box.root, 'plugins');
    const root = createHash('sha256').update(realpathSync.native(box.repo)).digest('hex');
    const file = join(plugins, 'data', 'koala-koalacode', 'rooms', root);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '{}');
    mkdirSync(join(box.home, '.claude'), { recursive: true });
    symlinkSync(plugins, join(box.home, '.claude', 'plugins'));

    const result = await koala(['uninstall', '--yes']);
    assert.deepEqual(connection(), { ok: false, code: 'notConnected' });
    assert.deepEqual(box.written(), []);
    assert.deepEqual(JSON.parse(readFileSync(join(box.root, 'vault.json'), 'utf8')), {});
    assert.equal(result.exit, 1, result.stderr);
    assert.match(result.stderr, /Removed the token and connection details.*hook state/);
    assert.ok(result.stderr.includes('~/.koalacode/hooks/codex'));
    assert.ok(result.stderr.includes('~/.claude/plugins/data/koala-koalacode'));
    // KC-297: the files are named by hashes, so the advice is whole folders, with what that costs.
    assert.match(result.stderr, /delete whole folders/);
    assert.match(result.stderr, /close every Claude Code and Codex session/);
    assert.match(result.stderr, /every room on this computer/);
    assert.doesNotMatch(result.stderr, /only this repository’s remaining files/);
    assert.equal(readFileSync(file, 'utf8'), '{}');
  });

  test('can remove leftover hook state after the connection is gone', async () => {
    const rooms = join(box.home, '.koalacode', 'hooks', 'codex', 'rooms');
    mkdirSync(rooms, { recursive: true });
    const file = join(
      rooms,
      createHash('sha256').update(realpathSync.native(box.repo)).digest('hex'),
    );
    writeFileSync(file, '{}');
    const result = await koala(['uninstall', '--yes', '--json']);
    assert.equal(result.exit, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).removed, true);
    assert.ok(!existsSync(file));
  });

  test('removes the token and the record, only after consent', async () => {
    await koala(['join', link(), '--yes']);
    await koala(['uninstall'], { ask: answering('n') });
    assert.ok(connection().ok);
    const result = await koala(['uninstall', '--yes']);
    assert.equal(result.exit, 0, result.stderr);
    assert.deepEqual(connection(), { ok: false, code: 'notConnected' });
    assert.deepEqual(box.written(), []);
    assert.match((await koala(['uninstall'])).stdout, /Nothing was changed/);
  });
});
