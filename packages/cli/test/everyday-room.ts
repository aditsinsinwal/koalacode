/**
 * KC-233. KC-267. Issue #159. I/O confined to temporary repositories and a loopback room.
 * Reads synthetic CLI results and saved test connections.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { startServer } from '../../server/src/index.ts';
import { run } from '../src/cli.ts';
import { createClient } from '../src/client/index.ts';
import { loadConnection } from '../src/config/index.ts';
import { type Sandbox, sandbox } from './sandbox.ts';

/**
 * The tests' own clients wait this long. The 800 ms default is for hooks, and a busy runner's disk
 * can wait longer than that (issue #159). The tests of the limit itself make their own clients.
 */
const PATIENT_MS = 30_000;

function commands(box: Sandbox) {
  /** `columns` is the width of a terminal the output reaches. */
  async function inTerminal(columns: number | undefined, ...args: string[]) {
    let stdout = '';
    let stderr = '';
    const exit = await run(args, {
      cwd: box.repo,
      env: box.env,
      ask: null,
      columns,
      stdout: (line) => {
        stdout += line;
      },
      stderr: (line) => {
        stderr += line;
      },
    });
    return { exit, stdout, stderr };
  }
  const execute = (...args: string[]) => inTerminal(undefined, ...args);
  /** Issue #131. Runs at a terminal where each question gets `reply`, `null` for end of input. */
  async function atTerminal(reply: string | null, ...args: string[]) {
    let stdout = '';
    let stderr = '';
    const asked: string[] = [];
    const exit = await run(args, {
      cwd: box.repo,
      env: box.env,
      ask: async (question) => {
        asked.push(question);
        return reply;
      },
      stdout: (line) => {
        stdout += line;
      },
      stderr: (line) => {
        stderr += line;
      },
    });
    return { exit, stdout, stderr, asked };
  }
  function check(success: boolean) {
    return async <T = Record<string, unknown>>(...args: string[]): Promise<T> => {
      const result = await execute(...args, '--json');
      assert.equal(result.exit === 0, success, result.stdout);
      return JSON.parse(result.stdout) as T;
    };
  }
  return { execute, inTerminal, atTerminal, call: check(true), fail: check(false) };
}

export async function room(t: TestContext) {
  const box = sandbox();
  const second = sandbox();
  t.after(() => {
    box.remove();
    second.remove();
  });
  const started = await startServer({ file: join(box.root, 'room.db') });
  assert.ok(started.ok);
  const server = started.value;
  t.after(() => server.close());
  assert.ok(server.setupCode);
  const owner = commands(box);
  const secondName = 'member-two';
  const created = await owner.call<{ invites: [{ link: string }] }>(
    'init',
    '--server',
    server.url,
    '--setup-code',
    server.setupCode,
    '--name',
    'sample',
    '--owner',
    'member-one',
    '--members',
    `${secondName}:operator`,
    '--retention',
    '7,30',
  );
  const other = commands(second);
  await other.call('join', created.invites[0].link, '--yes');
  function connection(s: Sandbox) {
    const saved = loadConnection(s.repo, { env: s.env, platform: process.platform });
    assert.ok(saved.ok);
    return saved.value;
  }
  const saved = connection(box);
  const peer = connection(second);
  return {
    ...owner,
    repo: box.repo,
    env: box.env,
    memberId: saved.member.id,
    secondCall: other.call,
    secondExecute: other.execute,
    secondName,
    secondMemberId: peer.member.id,
    client: createClient({ ...saved, client: 'cli', timeoutMs: PATIENT_MS }),
    secondClient: createClient({ ...peer, client: 'cli', timeoutMs: PATIENT_MS }),
  };
}
