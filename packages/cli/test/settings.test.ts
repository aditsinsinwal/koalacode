/**
 * KC-267. `koala settings retention` against a real room server on loopback.
 *
 * Purity: I/O. Temporary repositories and a room server on loopback only.
 * Reads: synthetic command replies and the room's own settings. All data is made up.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeFailure } from '@koalacode/core';
import { run } from '../src/cli.ts';
import { saveConnection } from '../src/config/index.ts';
import type { Ask } from '../src/prompt.ts';
import { DELETED, FOR_GOOD } from '../src/settings.ts';
import { room } from './everyday-room.ts';
import { sandbox, TOKEN } from './sandbox.ts';
import { startStub } from './stub-server.ts';

/** `koala init` in the room helper chose 7 days of events and 30 days of content. */
const START = { events: { keep: 'days', days: 7 }, content: { keep: 'days', days: 30 } };

async function kept(client: Awaited<ReturnType<typeof room>>['client']) {
  const settings = await client.call('GET /v1/settings');
  assert.ok(settings.ok, JSON.stringify(settings));
  return settings.value.retention;
}

/** Runs at a "terminal" that answers each question with `answer` and records it. */
async function atTerminal(repo: string, env: NodeJS.ProcessEnv, answer: string, args: string[]) {
  const asked: string[] = [];
  const ask: Ask = async (question) => {
    asked.push(question);
    return answer;
  };
  let stdout = '';
  let stderr = '';
  const exit = await run(['settings', 'retention', ...args], {
    cwd: repo,
    env,
    timeoutMs: 30_000,
    ask,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { exit, stdout, stderr, asked };
}

test('the owner sees how long each kind of data is kept', async (t) => {
  const { execute, call } = await room(t);
  const shown = await execute('settings', 'retention');
  assert.equal(shown.exit, 0, shown.stderr);
  assert.match(shown.stdout, /Events \(activity\): 7 days/);
  assert.match(shown.stdout, /Content \(decisions, tasks, handoffs and nudges\): 30 days/);
  assert.ok(shown.stdout.includes(DELETED), shown.stdout);
  assert.deepEqual(await call('settings', 'retention'), { retention: START });
});

test('a longer time is saved without asking, and --json says what changed', async (t) => {
  const { call, client, repo, env } = await room(t);
  const result = await call('settings', 'retention', '--events', '90');
  assert.deepEqual(result, {
    changed: true,
    retention: { ...START, events: { keep: 'days', days: 90 } },
    before: START,
  });
  // A terminal is never asked for a longer time, "until I delete it" included.
  const longer = await atTerminal(repo, env, 'n', ['--content', 'until-deleted']);
  assert.equal(longer.exit, 0, longer.stderr);
  assert.deepEqual(longer.asked, []);
  assert.match(longer.stdout, /Content \(decisions, tasks, handoffs and nudges\): until the owner/);
  assert.deepEqual(await kept(client), {
    events: { keep: 'days', days: 90 },
    content: { keep: 'until-deleted' },
  });
  // The same values again change nothing.
  assert.deepEqual(await call('settings', 'retention', '--events', '90'), {
    changed: false,
    retention: await kept(client),
  });
});

test('a shorter time is saved with --yes, and says the data goes for good', async (t) => {
  const { execute, call, client } = await room(t);
  const result = await execute('settings', 'retention', '--content', '7', '--yes');
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stdout, /Content \(decisions, tasks, handoffs and nudges\): 7 days/);
  assert.ok(result.stdout.includes(`${DELETED} ${FOR_GOOD}`), result.stdout);
  assert.match(result.stdout, /except from a backup/);
  assert.deepEqual((await kept(client)).content, { keep: 'days', days: 7 });
  // "Until I delete it" to a number of days is shorter too.
  await call('settings', 'retention', '--events', 'until-deleted');
  const json = await call('settings', 'retention', '--events', '365', '--yes');
  assert.deepEqual(json['retention'], {
    events: { keep: 'days', days: 365 },
    content: { keep: 'days', days: 7 },
  });
});

test('a shorter time is refused without --yes when nothing can ask', async (t) => {
  const { execute, client } = await room(t);
  for (const args of [
    ['--events', '1'],
    ['--events', '1', '--json'],
    ['--events', '30', '--content', '1'],
  ]) {
    const result = await execute('settings', 'retention', ...args);
    assert.equal(result.exit, 2, result.stdout);
    const text = args.includes('--json')
      ? (JSON.parse(result.stdout) as { message: string; next: string; code: string })
      : { message: result.stderr, next: result.stderr, code: 'usage' };
    assert.equal(text.code, 'usage');
    assert.match(text.message, /Keeping data for less time needs `--yes`/);
    assert.match(text.next, /deletes data for good, except from a backup/);
    assert.match(
      text.next,
      new RegExp(`koala settings retention ${args.filter((a) => a !== '--json').join(' ')} --yes`),
    );
  }
  assert.deepEqual(await kept(client), START);
});

test('a terminal asks first, and saves only after yes', async (t) => {
  const { client, repo, env } = await room(t);
  const no = await atTerminal(repo, env, 'n', ['--content', '7']);
  assert.equal(no.exit, 0, no.stderr);
  assert.equal(no.asked.length, 1);
  // As the dashboard's confirmation and docs/privacy.md say it.
  assert.ok(no.asked[0]?.includes(DELETED), no.asked[0]);
  assert.match(no.asked[0] ?? '', /Nobody can bring it back, except from a backup\./);
  assert.match(
    no.asked[0] ?? '',
    /Now:\n.*7 days\n.*30 days\nAfter the change:\n.*7 days\n.*7 days/,
  );
  assert.match(no.stdout, /Nothing was changed/);
  assert.deepEqual(await kept(client), START);
  const yes = await atTerminal(repo, env, 'y', ['--content', '7']);
  assert.equal(yes.exit, 0, yes.stderr);
  assert.deepEqual((await kept(client)).content, { keep: 'days', days: 7 });
});

test('a value that is not a choice is refused before any request', async (t) => {
  const { execute } = await room(t);
  // A folder with no room: reaching the connection would be `notConnected`, exit 4.
  const lone = sandbox();
  t.after(() => lone.remove());
  for (const value of ['0', '3651', '30.5', '-7', 'forever', '7d', ' 30', '']) {
    for (const flag of ['--events', '--content']) {
      const args = ['settings', 'retention', `${flag}=${value}`, '--yes', '--json'];
      for (const where of [lone, undefined]) {
        let stdout = '';
        const exit = where
          ? await run(args, {
              cwd: where.repo,
              env: where.env,
              ask: null,
              stdout: (text) => {
                stdout += text;
              },
              stderr: () => {},
            })
          : await execute(...args).then((result) => {
              stdout = result.stdout;
              return result.exit;
            });
        assert.equal(exit, 2, `${flag}=${value}: ${stdout}`);
        const error = JSON.parse(stdout) as { code: string; message: string };
        assert.equal(error.code, 'usage');
        assert.match(
          error.message,
          new RegExp(`\`${flag}\` takes a number of days from 1 to 3650`),
        );
      }
    }
  }
  for (const words of [[], ['goal'], ['retention', 'extra']]) {
    assert.equal((await execute('settings', ...words)).exit, 2, words.join(' '));
  }
});

test('a member who is not the owner is refused', async (t) => {
  const { secondExecute, client } = await room(t);
  for (const args of [[], ['--events', '365']]) {
    const result = await secondExecute('settings', 'retention', ...args, '--json');
    assert.equal(result.exit, 1, result.stdout);
    assert.equal(JSON.parse(result.stdout).code, 'roleDenied');
  }
  assert.deepEqual(await kept(client), START);
});

test('an agent session is refused, as for koala revoke and koala watch', async (t) => {
  const { execute, env, client } = await room(t);
  for (const key of ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'CLAUDE_PLUGIN_ROOT']) {
    env[key] = 's_settings';
    for (const args of [[], ['--content', '1', '--yes']]) {
      const result = await execute('settings', 'retention', ...args, '--json');
      assert.equal(result.exit, 1, result.stdout);
      assert.deepEqual(JSON.parse(result.stdout).params, { reason: 'person-only' });
    }
    delete env[key];
  }
  assert.deepEqual(await kept(client), START);
});

test('unreadable retention replies disclose neither the body nor a stack', async (t) => {
  const box = sandbox();
  t.after(box.remove);
  const stub = await startStub({ keepAlive: false });
  t.after(stub.close);
  const saved = saveConnection(
    box.repo,
    {
      serverUrl: stub.url,
      token: TOKEN,
      room: { id: 'r_1', name: 'Harbour' },
      member: { id: 'm_1', name: 'owner' },
      expiresAt: null,
    },
    { env: box.env, platform: process.platform },
  );
  assert.ok(saved.ok);
  const serverError = {
    code: 'roomUnreachable',
    params: { reason: 'server-error', failMode: null },
  } as const;
  for (const method of ['GET', 'PATCH']) {
    for (const reply of [
      { status: 500, body: { error: { ...serverError, ...describeFailure(serverError) } } },
      { status: 502, body: '<html>canary</html>' },
      { status: 200, body: '{canary' },
      { status: 200, body: ['canary'] },
      { status: 200, body: { retention: { events: START.events }, detail: 'canary' } },
      { status: 200, body: { retention: { ...START, events: { keep: 'days', days: 'canary' } } } },
    ]) {
      stub.replies.set('GET /v1/settings', { body: { retention: START } });
      stub.replies.set(`${method} /v1/settings`, reply);
      stub.seen.length = 0;
      const result = await atTerminal(box.repo, box.env, 'y', ['--events', '90']);
      assert.equal(result.exit, reply.status === 200 ? 1 : 3, result.stderr);
      assert.equal(result.stdout, '');
      if (reply.status === 200)
        assert.match(result.stderr, /retention settings that koala cannot read/);
      else assert.match(result.stderr, /The room server ran into a problem\./);
      assert.doesNotMatch(result.stderr, /canary|SyntaxError|TypeError|\n\s*at /);
      assert.equal(stub.seen.length, method === 'GET' ? 1 : 2);
    }
  }
});
