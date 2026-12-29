/**
 * KC-240, issue #159. A real loopback room, two members and a repository, shared by the `koala task` tests.
 *
 * Purity: I/O. Temporary repositories, a loopback server in front of a room started in-process.
 * Reads: synthetic tasks, git state in the sandbox and the room's replies.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Lease, Task } from '@koalacode/core';
import { startServer } from '../../server/src/index.ts';
import { type Io, run } from '../src/cli.ts';
import { createClient } from '../src/client/index.ts';
import { loadConnection } from '../src/config/index.ts';
import { type Sandbox, sandbox } from './sandbox.ts';

/**
 * The tests' own clients wait this long. The 800 ms default is for hooks, and a busy runner's disk
 * can wait longer than that (issue #159). The tests of the limit itself make their own clients.
 */
const PATIENT_MS = 30_000;

export function commands(box: Sandbox) {
  async function execute(args: string[], more: Partial<Io> = {}) {
    let stdout = '';
    let stderr = '';
    const exit = await run(args, {
      cwd: box.repo,
      env: box.env,
      ask: null,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      ...more,
    });
    return { exit, stdout, stderr };
  }
  return execute;
}

/**
 * What the front does with one request: pass it on, drop it as a lost connection, rewrite the room's
 * answer, or answer for the room without passing it on.
 */
export type Action =
  undefined | 'drop' | ((body: string) => string) | { status: number; body: string };
export type Intercept = (method: string, path: string) => Action | Promise<Action>;

/**
 * A loopback server in front of the room, so a test can drop a request or change an answer the way
 * a lost connection or a newer room would. It passes everything on until a test says otherwise.
 */
export async function front(t: TestContext, target: string) {
  const state: { intercept: Intercept } = { intercept: () => undefined };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const method = req.method ?? 'GET';
    const path = req.url ?? '/';
    const action = await state.intercept(method, path);
    if (action === 'drop') {
      req.socket.destroy();
      return;
    }
    if (typeof action === 'object') {
      res.writeHead(action.status, { 'content-type': 'application/json' });
      res.end(action.body);
      return;
    }
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === 'string' && !['host', 'connection', 'content-length'].includes(name)) {
        headers[name] = value;
      }
    }
    const answer = await fetch(new URL(path, target), {
      method,
      headers,
      ...(chunks.length > 0 && { body: Buffer.concat(chunks) }),
    });
    const text = await answer.text();
    res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? '' });
    res.end(typeof action === 'function' ? action(text) : text);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(
    () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  );
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, state };
}

/** Rewrites each task in an answer listing tasks. */
export const rewriteTasks =
  (change: (task: Record<string, unknown>) => void): Action =>
  (body) => {
    const parsed = JSON.parse(body) as { items: Record<string, unknown>[] };
    for (const item of parsed.items) change(item);
    return JSON.stringify(parsed);
  };

export const isTaskList = (method: string, path: string) =>
  method === 'GET' && path.startsWith('/v1/tasks');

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
  const proxy = await front(t, server.url);
  const koala = commands(box);
  const made = await koala([
    'init',
    ...['--server', proxy.url, '--setup-code', server.setupCode, '--name', 'sample'],
    ...['--owner', 'member-one', '--members', 'member-two:contributor', '--retention', '7,30'],
    '--json',
  ]);
  assert.equal(made.exit, 0, made.stdout);
  const link = (JSON.parse(made.stdout) as { invites: [{ link: string }] }).invites[0].link;
  const joined = await commands(second)(['join', link, '--yes', '--json']);
  assert.equal(joined.exit, 0, joined.stdout);
  const saved = (s: Sandbox) => {
    const found = loadConnection(s.repo, { env: s.env, platform: process.platform });
    assert.ok(found.ok);
    return found.value;
  };
  const mine = saved(box);
  const theirs = saved(second);
  const client = createClient({ ...mine, client: 'cli', timeoutMs: PATIENT_MS });
  const other = createClient({ ...theirs, client: 'cli', timeoutMs: PATIENT_MS });

  const git = (args: string[], cwd = box.repo) => {
    const result = spawnSync('git', args, { cwd, env: box.env, encoding: 'utf8' });
    return { ok: result.status === 0, out: result.stdout.trim() };
  };
  const newTask = async (globs: string[] = ['src/api/**']) => {
    const created = await client.call('POST /v1/tasks', {
      body: { title: 'Add the endpoint', globs },
    });
    assert.ok(created.ok);
    return created.value;
  };
  const task = async (id: string): Promise<Task> => {
    const listed = await client.call('GET /v1/tasks');
    assert.ok(listed.ok);
    const found = listed.value.items.find((item) => item.id === id);
    assert.ok(found);
    return found;
  };
  const leases = async (): Promise<Lease[]> => {
    const listed = await client.call('GET /v1/leases');
    assert.ok(listed.ok);
    return listed.value.items;
  };
  const handoffs = async () => {
    const listed = await client.call('GET /v1/handoffs');
    assert.ok(listed.ok);
    return listed.value.items;
  };
  return {
    box,
    koala,
    /** Decides what the front does with each request, this test's own included. */
    intercept: (rule: Intercept = () => undefined) => {
      proxy.state.intercept = rule;
    },
    /** The second member's `koala`, run in their own repository. */
    theirs: commands(second),
    git,
    /** This member's own client, as `koala` uses it. */
    client,
    /** A client for this member's agent in the session `sessionId`, registered first. */
    agent: (sessionId: string) =>
      createClient({ ...mine, client: 'claude-code', sessionId, timeoutMs: PATIENT_MS }),
    me: mine.member.id,
    otherId: theirs.member.id,
    other,
    newTask,
    task,
    leases,
    handoffs,
  };
}

export type Room = Awaited<ReturnType<typeof room>>;

/** Each subcommand gives one sentence for what happened and one for what to do next. */
export function sentenceAndNext(stderr: string) {
  const lines = stderr.trimEnd().split('\n');
  assert.equal(lines.length, 2, stderr);
  for (const line of lines) assert.match(line, /^[A-Z`].*[.?]$/, line);
}

export const worktreeOf = (r: Room, id: string) => join(r.box.root, `repo-${id}`);

export async function started(r: Room, id: string, ...more: string[]) {
  const result = await r.koala(['task', 'start', id, ...more, '--json']);
  assert.equal(result.exit, 0, result.stdout);
  return JSON.parse(result.stdout) as {
    branch: string;
    worktree: string;
    worktreeCreated: boolean;
    branchCreated: boolean;
    lease: Lease;
  };
}

/** Refs of the repository and of its remote, which `finish` must leave as they are. */
export function refs(r: Room, remote: string) {
  return {
    local: r.git(['for-each-ref', '--format=%(refname) %(objectname)']).out,
    remote: r.git(['for-each-ref', '--format=%(refname) %(objectname)'], remote).out,
  };
}

export function withRemote(r: Room) {
  const remote = join(r.box.root, 'remote.git');
  assert.ok(r.git(['init', '--quiet', '--bare', remote]).ok);
  assert.ok(r.git(['remote', 'add', 'origin', remote]).ok);
  assert.ok(r.git(['push', '--quiet', 'origin', 'main']).ok);
  return remote;
}

export const commit = (r: Room, cwd: string, message: string) =>
  assert.ok(
    r.git(
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.invalid',
        'commit',
        '-qm',
        message,
        '--allow-empty',
      ],
      cwd,
    ).ok,
  );

/** Makes the room unreachable for the requests `when` picks, and passes the rest on. */
export function cutOff(r: Room, when: (path: string, method: string) => boolean) {
  r.intercept((method, path) => (when(path, method) ? 'drop' : undefined));
  return () => r.intercept();
}

/** A folder nothing can be made in. The sandbox can still remove it, as it stays empty. */
export function lockedFolder(r: Room, name = 'locked') {
  const locked = join(r.box.root, name);
  mkdirSync(locked, { mode: 0o555 });
  return join(locked, 'tree');
}
