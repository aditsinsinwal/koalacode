/**
 * KC-211. The `koala` command framework: flags, output, exit codes, prompts and agent sessions.
 *
 * Purity: I/O. Starts the `koala` command with a temporary HOME. No network.
 * Reads: the package manifest.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { delimiter, dirname } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { describeFailure, ERROR_CODES, HEADERS } from '@koalacode/core';
import { type Command, type Io, run } from '../src/cli.ts';
import { localError, printable, printableText, roomError, visible } from '../src/errors.ts';
import { detectSession, sessionHeaders } from '../src/session.ts';
import { sandbox, TOKEN } from './sandbox.ts';

const box = sandbox();
after(() => box.remove());

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
  bin: Record<string, string>;
};

async function koala(argv: string[], commands?: Command[], more: Partial<Io> = {}) {
  let stdout = '';
  let stderr = '';
  const io: Io = {
    env: box.env,
    cwd: box.repo,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    ask: null,
    ...more,
  };
  const exit = await run(argv, io, commands);
  return { exit, stdout, stderr };
}

const command = (more: Partial<Command> = {}): Command => ({
  name: 'try',
  summary: 'A command for the tests.',
  flags: { colour: { type: 'string', description: 'A colour.' } },
  talksToRoom: false,
  run: async () => ({ ok: true, value: { done: true }, text: 'Done.' }),
  ...more,
});

describe('the koala binary', () => {
  test('has both names in the manifest', () => {
    assert.deepEqual(manifest.bin, { koala: './src/main.ts', koalacode: './src/main.ts' });
  });

  for (const name of Object.keys(manifest.bin)) {
    test(`${name} runs from the workspace's node_modules/.bin`, () => {
      const bin = fileURLToPath(new URL(`../../../node_modules/.bin/${name}`, import.meta.url));
      const result = spawnSync(bin, ['--version'], {
        cwd: box.repo,
        env: { ...box.env, PATH: [dirname(process.execPath), box.bin].join(delimiter) },
        encoding: 'utf8',
      });
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, `${manifest.version}\n`);
      assert.equal(result.status, 0);
    });
  }

  test('exits 2 on a usage error, without waiting for input', () => {
    const main = fileURLToPath(new URL('../src/main.ts', import.meta.url));
    const result = spawnSync(process.execPath, [main, 'frobnicate'], {
      cwd: box.repo,
      env: box.env,
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /frobnicate/);
    assert.equal(result.stdout, '');
  });
});

describe('commands and flags', () => {
  test('help lists commands and exit codes, however it is asked for', async () => {
    const first = await koala(['help']);
    assert.equal(first.exit, 0);
    assert.match(first.stdout, /help/);
    assert.match(first.stdout, /3 {2}/);
    for (const argv of [[], ['--help'], ['help', '--help']]) {
      assert.equal((await koala(argv)).stdout.length > 0, true, argv.join(' '));
      assert.equal((await koala(argv)).exit, 0, argv.join(' '));
    }
    assert.match((await koala(['try', '--help'], [command()])).stdout, /--colour/);
    assert.match((await koala(['help', 'try'], [command()])).stdout, /--colour/);
  });

  test('--json works on help, --version and a command', async () => {
    const help = JSON.parse((await koala(['help', '--json'])).stdout) as { commands: unknown[] };
    assert.ok(help.commands.length > 0);
    const version = await koala(['--version', '--json']);
    assert.deepEqual(JSON.parse(version.stdout), { version: manifest.version });
    const done = await koala(['try', '--json'], [command()]);
    assert.deepEqual(JSON.parse(done.stdout), { done: true });
    assert.equal((await koala(['try'], [command()])).stdout, 'Done.\n');
  });

  test('unknown commands, flags and extra words are usage errors', async () => {
    const bad = [
      ['frobnicate'],
      ['help', 'frobnicate'],
      ['--colour', 'red'],
      ['try', '--shade'],
      ['try', '--colour'],
      ['try', 'extra'],
      ['--version', 'extra'],
    ];
    for (const argv of bad) {
      const result = await koala(argv, [command()]);
      assert.equal(result.exit, 2, argv.join(' '));
      assert.match(result.stderr, /koala help/, argv.join(' '));
      assert.equal(result.stdout, '', argv.join(' '));
    }
    const json = await koala(['frobnicate', '--json'], [command()]);
    const body = JSON.parse(json.stdout) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ['code', 'message', 'next', 'params']);
    assert.equal(body['code'], 'usage');
  });

  test('never repeats a token, in an error or in output', async () => {
    const leaky = [
      command({ run: async () => Promise.reject(new Error(`boom ${TOKEN}`)) }),
      command({ name: 'echo', run: async () => ({ ok: true, value: { TOKEN }, text: TOKEN }) }),
      command({
        name: 'deny',
        run: async () => ({
          ok: false,
          error: roomError({ code: 'later', params: { TOKEN }, message: TOKEN, next: TOKEN }),
        }),
      }),
    ];
    for (const json of [[], ['--json']]) {
      for (const argv of [
        ['try'],
        ['echo'],
        ['deny'],
        [TOKEN],
        ['try', `--token=${TOKEN}`],
        ['try', TOKEN],
        ['try', `--${TOKEN}`],
      ]) {
        const result = await koala([...argv, ...json], leaky);
        assert.ok(!`${result.stdout}${result.stderr}`.includes('canary'), argv.join(' '));
      }
    }
  });

  test('an unexpected failure exits 5 and shows no detail', async () => {
    const boom = command({ run: async () => Promise.reject(new Error('internal detail')) });
    const result = await koala(['try'], [boom]);
    assert.equal(result.exit, 5);
    assert.ok(!result.stderr.includes('internal detail'));
  });
});

describe('prompts', () => {
  const asking = command({
    run: async ({ prompt }) => {
      const colour = await prompt.answer('colour', 'Which colour?');
      return colour.ok
        ? { ok: true, value: { colour: colour.value }, text: colour.value }
        : { ok: false, error: colour.error };
    },
  });

  test('take the flag without asking', async () => {
    const ask = () => assert.fail('asked');
    assert.equal((await koala(['try', '--colour', 'red'], [asking], { ask })).stdout, 'red\n');
  });

  test('ask a person at a terminal, but never with --json', async () => {
    const ask = async () => 'blue';
    assert.equal((await koala(['try'], [asking], { ask })).stdout, 'blue\n');
    assert.equal((await koala(['try', '--json'], [asking], { ask })).exit, 2);
  });

  test('confirm with a flag, or a typed yes', async () => {
    const confirming = command({
      flags: { yes: { type: 'boolean', description: 'Do not ask.' } },
      run: async ({ prompt }) => {
        const sure = await prompt.confirm('yes', 'Sure?');
        return sure.ok
          ? { ok: true, value: sure.value, text: String(sure.value) }
          : { ok: false, error: sure.error };
      },
    });
    assert.equal((await koala(['try', '--yes'], [confirming])).stdout, 'true\n');
    for (const [typed, result] of [
      ['y', 'true'],
      ['', 'false'],
      ['no', 'false'],
    ] as const) {
      const ask = async () => typed;
      assert.equal((await koala(['try'], [confirming], { ask })).stdout, `${result}\n`);
    }
    const none = await koala(['try'], [confirming]);
    assert.equal(none.exit, 2);
    assert.match(none.stderr, /--yes/);
  });

  test('without a terminal or an answer are usage errors that name the flag', async () => {
    for (const ask of [null, async () => null]) {
      const result = await koala(['try'], [asking], { ask });
      assert.equal(result.exit, 2);
      assert.match(result.stderr, /--colour/);
    }
  });
});

describe('errors', () => {
  test('show a sentence and a next step for every code in the catalogue', () => {
    const params = { reason: 'timeout', failMode: null };
    const failure = { code: 'roomUnreachable' as const, params: params as never };
    const error = roomError({ ...failure, message: '', next: '' });
    assert.equal(error.message, describeFailure(failure).message);
    assert.equal(error.exit, 3);
    for (const code of ERROR_CODES) {
      const shown = roomError({ code, params: {}, message: '', next: '' });
      assert.ok(shown.message.length > 10 && !shown.message.includes('undefined'), code);
      assert.ok(shown.next.length > 0, code);
    }
  });

  test('map to the documented exit codes', () => {
    const exit = (code: string) => roomError({ code, params: {}, message: 'm.', next: 'n.' }).exit;
    assert.equal(exit('leaseConflict'), 1);
    assert.equal(exit('somethingNew'), 1);
    assert.equal(exit('roomUnreachable'), 3);
    assert.equal(exit('tokenInvalid'), 4);
    assert.equal(exit('versionMismatch'), 4);
    assert.equal(localError('notConnected').exit, 4);
    assert.equal(localError('sessionUnusable').exit, 1);
  });

  test('keep the server’s words for a new code, without terminal control characters', async () => {
    const deny = command({
      run: async () => ({
        ok: false,
        error: roomError({
          code: 'somethingNew',
          params: {},
          message: 'No\u001b[2J\u202e.',
          next: 'Wait.',
        }),
      }),
    });
    const text = await koala(['try'], [deny]);
    assert.equal(text.stderr, 'No\\u{1b}[2J\\u{202e}.\nWait.\n');
    assert.ok(!text.stderr.includes('somethingNew'));
    const json = JSON.parse((await koala(['try', '--json'], [deny])).stdout) as { code: string };
    assert.equal(json.code, 'somethingNew');
  });

  test('write out hidden characters only once and preserve paths in retries', () => {
    for (const show of [printable, printableText]) {
      const once = show('a b\u00a0c\u2009d\u200b\\path');
      assert.equal(once, 'a b\\u{a0}c\\u{2009}d\\u{200b}\\path');
      assert.equal(show(once), once);
    }
    assert.equal(visible('a b\u00a0\\u{A0}'), 'a b\\u{A0}\\\\u{A0}');
  });

  test('an unknown command shows a zero-width space with a single backslash', async () => {
    const { stderr } = await koala(['sta\u200btus']);
    assert.equal(stderr.split('\n')[0], 'There is no `koala sta\\u{200b}tus` command.');
  });

  test('write hidden characters out, so one path cannot pass for another', () => {
    const hidden = ['\u200b', '\u202e', '\u2066', '\u00ad', '\u3164', '\u2028', '\u0007', '\n'];
    const path = `src/${hidden.join('')}api.ts`;
    assert.equal(
      printable(path),
      'src/\\u{200b}\\u{202e}\\u{2066}\\u{ad}\\u{3164}\\u{2028}\\u{7}\\u{a}api.ts',
    );
    assert.equal(printable('src/api.ts'), 'src/api.ts');
    assert.equal(printable('src/café — ünïcode.ts'), 'src/café — ünïcode.ts');
  });
});

describe('agent sessions', () => {
  test('send Koala-Session inside Claude Code, and nothing for a person', () => {
    const person = detectSession({});
    assert.deepEqual(person, { ok: true, value: { kind: 'person' } });
    const agent = detectSession({ CLAUDE_CODE_SESSION_ID: 's-1', CLAUDECODE: '1' });
    assert.ok(agent.ok && person.ok);
    assert.deepEqual(agent.value, { kind: 'agent', client: 'claude-code', sessionId: 's-1' });
    assert.deepEqual(sessionHeaders(agent.value), { [HEADERS.session]: 's-1' });
    assert.deepEqual(sessionHeaders(person.value), {});
  });

  test('never drop to a person when the session id is unusable', async () => {
    const unusable = [
      { CLAUDE_CODE_SESSION_ID: '' },
      { CLAUDE_CODE_SESSION_ID: 'a\nb' },
      { CLAUDE_CODE_SESSION_ID: 'x'.repeat(65) },
      { CLAUDECODE: '1' },
    ];
    const room = command({ talksToRoom: true, run: async () => assert.fail('ran') });
    for (const more of unusable) {
      assert.deepEqual(detectSession(more), { ok: false, code: 'sessionUnusable' });
      const result = await koala(['try'], [room], { env: { ...box.env, ...more } });
      assert.equal(result.exit, 1, JSON.stringify(more));
    }
  });

  test('a plugin hook with only plugin variables is an agent shell, never a person (#81)', async () => {
    const room = command({ talksToRoom: true, run: async () => assert.fail('ran') });
    const people = command({ peopleOnly: true, run: async () => assert.fail('ran') });
    for (const name of ['PLUGIN_ROOT', 'PLUGIN_DATA', 'CLAUDE_PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA']) {
      for (const value of ['/plugins/koalacode', '']) {
        const env = { [name]: value };
        assert.deepEqual(detectSession(env), { ok: false, code: 'agentShell' }, name);
        for (const each of [room, people]) {
          const result = await koala(['try'], [each], { env: { ...box.env, ...env } });
          assert.equal(result.exit, 1, `${name} ${each.peopleOnly ? 'people-only' : 'room'}`);
        }
      }
    }
    // A Claude Code plugin hook also has Claude Code's own markers, and stays that session.
    const claude = detectSession({ CLAUDE_PLUGIN_ROOT: '/p', CLAUDE_CODE_SESSION_ID: 's_1' });
    assert.deepEqual(claude, {
      ok: true,
      value: { kind: 'agent', client: 'claude-code', sessionId: 's_1' },
    });
  });

  test('the next step for a Codex shell or plugin hook is not to start a new session', async () => {
    const room = command({ talksToRoom: true, run: async () => assert.fail('ran') });
    for (const env of [{ CODEX_THREAD_ID: 't' }, { PLUGIN_ROOT: '/p' }]) {
      const result = await koala(['try'], [room], { env: { ...box.env, ...env } });
      assert.match(result.stderr, /terminal that Claude Code or Codex did not start/);
      assert.doesNotMatch(result.stderr, /new session/);
    }
    const claude = await koala(['try'], [room], { env: { ...box.env, CLAUDECODE: '1' } });
    assert.match(claude.stderr, /Start a new session/);
  });

  test('any Claude Code marker alone, with any value, is an agent and never a person', () => {
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION']) {
      for (const value of ['1', 'true', '']) {
        assert.deepEqual(
          detectSession({ [name]: value }),
          { ok: false, code: 'sessionUnusable' },
          `${name}=${value}`,
        );
        const agent = detectSession({ [name]: value, CLAUDE_CODE_SESSION_ID: 's_1' });
        assert.ok(agent.ok && agent.value.kind === 'agent', `${name}=${value} with a session id`);
      }
    }
  });

  test('a session id that redaction would change is refused, not sent', () => {
    const unsafe = ['k', 'c', '_', 'x'.repeat(43)].join('');
    assert.deepEqual(detectSession({ CLAUDE_CODE_SESSION_ID: unsafe }), {
      ok: false,
      code: 'sessionUnusable',
    });
  });

  test('reach a command that talks to the room', async () => {
    const room = command({
      talksToRoom: true,
      run: async ({ session }) => ({ ok: true, value: session, text: '' }),
    });
    const env = { ...box.env, CLAUDE_CODE_SESSION_ID: 's_9' };
    const result = await koala(['try', '--json'], [room], { env });
    assert.equal((JSON.parse(result.stdout) as { sessionId: string }).sessionId, 's_9');
  });
});
