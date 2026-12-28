/**
 * Issue #131. `koala approve` and `koala deny` show the request and ask a person at a terminal.
 * I/O with a loopback stub room and temporary repositories. All data is made up.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from '../src/cli.ts';
import { saveConnection } from '../src/config/index.ts';
import { visible } from '../src/decide.ts';
import { sandbox, TOKEN } from './sandbox.ts';
import { startStub } from './stub-server.ts';

const DECISION = 'POST /v1/approvals/{id}/decision';

async function stubRoom(t: import('node:test').TestContext) {
  const box = sandbox();
  t.after(box.remove);
  const stub = await startStub();
  t.after(stub.close);
  const saved = saveConnection(
    box.repo,
    {
      serverUrl: stub.url,
      token: TOKEN,
      room: { id: 'r_1', name: 'Room' },
      member: { id: 'm_sam', name: 'sam' },
      expiresAt: null,
    },
    { platform: process.platform, env: box.env },
  );
  assert.ok(saved.ok);
  stub.replies.set('GET /v1/approvals/{id}', {
    body: {
      id: 'p_1',
      subject: {
        actionClass: 'protected-path',
        paths: ['src/safe.ts', 'src/‮gnp.ts', 'src/zero​width.ts', 'back\\slash'],
      },
      callHash: null,
      state: 'pending',
      requestedBy: 'agent:claude-code:s_ana',
      onBehalfOf: 'human:m_ana',
      requestedAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-01T01:00:00.000Z',
      decidedBy: null,
      decidedAt: null,
      soleHumanSelfApproval: false,
    },
  });
  stub.replies.set('GET /v1/status', {
    body: { members: [{ id: 'm_ana', name: 'ana' }] },
  });
  stub.replies.set(DECISION, { body: { id: 'p_1', state: 'approved' } });
  const decisions = () => stub.seen.filter((seen) => seen.endpoint === DECISION);

  /** `reply` undefined means no terminal. `null` means input ended. */
  async function koala(args: string[], reply?: string | null, env: NodeJS.ProcessEnv = {}) {
    let stdout = '';
    let stderr = '';
    const asked: string[] = [];
    const exit = await run(args, {
      cwd: box.repo,
      env: { ...box.env, ...env },
      ask:
        reply === undefined
          ? null
          : async (question) => {
              asked.push(question);
              return reply;
            },
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    });
    return { exit, stdout, stderr, asked };
  }
  return { stub, koala, decisions };
}

test('without a terminal approve and deny refuse, --json too, and the room hears nothing', async (t) => {
  const { stub, koala } = await stubRoom(t);
  for (const name of ['approve', 'deny']) {
    const plain = await koala([name, 'p_1']);
    assert.equal(plain.exit, 1, plain.stderr);
    assert.match(plain.stderr, /asks a person at a terminal/);
    assert.match(plain.stderr, /No flag answers for you/);
    assert.equal(plain.stdout, '');

    const json = await koala([name, 'p_1', '--json']);
    assert.equal(json.exit, 1);
    const error = JSON.parse(json.stdout);
    assert.equal(error.code, 'terminalRequired');
    assert.match(error.next, /your own terminal/);
  }
  assert.deepEqual(stub.seen, []);
});

test('no flag answers for the person', async (t) => {
  const { koala, decisions } = await stubRoom(t);
  for (const flag of ['--yes', '--confirm', '--force']) {
    const result = await koala(['approve', 'p_1', flag]);
    assert.equal(result.exit, 2, flag);
    assert.match(result.stderr, /There is no `--/);
  }
  assert.deepEqual(decisions(), []);
  const help = await koala(['help', 'approve']);
  assert.match(help.stdout, /No flag skips the question, and without a terminal it refuses/);
  assert.doesNotMatch(help.stdout, /--yes/);
});

test('an agent shell is refused before anything is asked, even at a terminal', async (t) => {
  const { stub, koala } = await stubRoom(t);
  for (const env of [{ CLAUDE_CODE_SESSION_ID: 's_1' }, { CODEX_THREAD_ID: 't' }]) {
    const result = await koala(['approve', 'p_1', '--json'], 'y', env);
    assert.equal(result.exit, 1);
    assert.deepEqual(JSON.parse(result.stdout).params, { reason: 'person-only' });
    assert.deepEqual(result.asked, []);
  }
  assert.deepEqual(stub.seen, []);
});

test('the request is shown with hidden characters written out, and no is the default', async (t) => {
  const { koala, decisions } = await stubRoom(t);
  for (const reply of ['', 'n', 'no', 'yess', ' x', null]) {
    const result = await koala(['approve', 'p_1'], reply);
    assert.equal(result.exit, 0, String(reply));
    assert.match(result.stdout, /Nothing was decided/);
    assert.deepEqual(result.asked, ['Approve p_1? [y/N] ']);
    const shown = result.stderr;
    assert.match(shown, /asked for: +ana \(m_ana\)/);
    assert.match(shown, /asked by: +agent:claude-code:s_ana/);
    assert.match(shown, /kind: +protected-path/);
    assert.match(shown, /src\/safe\.ts/);
    assert.ok(shown.includes('src/\\u{202E}gnp.ts'), shown);
    assert.ok(shown.includes('src/zero\\u{200B}width.ts'), shown);
    assert.ok(shown.includes('back\\\\slash'), shown);
    for (const hidden of ['‮', '​']) assert.ok(!shown.includes(hidden), shown);
  }
  assert.deepEqual(decisions(), []);
});

test('yes decides, and with --json the result alone reaches stdout', async (t) => {
  const { koala, decisions } = await stubRoom(t);
  for (const reply of ['y', 'Yes', ' YES ']) {
    const result = await koala(['approve', 'p_1', '--json'], reply);
    assert.equal(result.exit, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { id: 'p_1', state: 'approved' });
    assert.match(result.stderr, /koala approve will decide this request as you/);
    assert.deepEqual(result.asked, ['Approve p_1? [y/N] ']);
  }
  const denied = await koala(['deny', 'p_1'], 'y');
  assert.equal(denied.exit, 0, denied.stderr);
  assert.deepEqual(denied.asked, ['Deny p_1? [y/N] ']);
  const bodies = decisions().map((seen) => seen.body);
  assert.deepEqual(bodies, [
    { decision: 'approved' },
    { decision: 'approved' },
    { decision: 'approved' },
    { decision: 'denied' },
  ]);
});

test('visible writes out every character that could hide text', () => {
  assert.equal(visible('a b/c.ts'), 'a b/c.ts');
  assert.equal(visible('\u001b[31m'), '\\u{1B}[31m');
  assert.equal(visible('a b c d‍e﻿'), 'a\\u{A0}b\\u{2028}c\\u{2029}d\\u{200D}e\\u{FEFF}');
  assert.equal(visible('\\u{202E}'), '\\\\u{202E}');
  // Letters that print as nothing: a Hangul filler, a grapheme joiner and a variation selector.
  assert.equal(
    visible('a\u3164b\u115Fc\u034Fd\uFE0Fe'),
    'a\\u{3164}b\\u{115F}c\\u{34F}d\\u{FE0F}e',
  );
});
