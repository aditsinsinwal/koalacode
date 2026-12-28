/**
 * KC-240. `koala task start` and `koala task finish` against a real loopback room.
 *
 * Purity: I/O. Temporary repositories, a bare remote, a fake editor and a room started in-process.
 * Reads: synthetic tasks, git state in the sandbox and the room's replies.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Lease, Task } from '@koalacode/core';
import { startServer } from '../../server/src/index.ts';
import { type Io, run } from '../src/cli.ts';
import { createClient } from '../src/client/index.ts';
import { loadConnection } from '../src/config/index.ts';
import { parseDraft } from '../src/task.ts';
import { type Sandbox, sandbox } from './sandbox.ts';

function commands(box: Sandbox) {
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

/** What the front does with one request: pass it on, drop it as a lost connection, or rewrite the answer. */
type Action = undefined | 'drop' | ((body: string) => string);
type Intercept = (method: string, path: string) => Action | Promise<Action>;

/**
 * A loopback server in front of the room, so a test can drop a request or change an answer the way
 * a lost connection or a newer room would. It passes everything on until a test says otherwise.
 */
async function front(t: TestContext, target: string) {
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
const rewriteTasks =
  (change: (task: Record<string, unknown>) => void): Action =>
  (body) => {
    const parsed = JSON.parse(body) as { items: Record<string, unknown>[] };
    for (const item of parsed.items) change(item);
    return JSON.stringify(parsed);
  };

const isTaskList = (method: string, path: string) =>
  method === 'GET' && path.startsWith('/v1/tasks');

async function room(t: TestContext) {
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
  const client = createClient({ ...mine, client: 'cli' });
  const other = createClient({ ...theirs, client: 'cli' });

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
    me: mine.member.id,
    otherId: theirs.member.id,
    other,
    newTask,
    task,
    leases,
    handoffs,
  };
}

type Room = Awaited<ReturnType<typeof room>>;

/** Each subcommand gives one sentence for what happened and one for what to do next. */
function sentenceAndNext(stderr: string) {
  const lines = stderr.trimEnd().split('\n');
  assert.equal(lines.length, 2, stderr);
  for (const line of lines) assert.match(line, /^[A-Z`].*[.?]$/, line);
}

const worktreeOf = (r: Room, id: string) => join(r.box.root, `repo-${id}`);

async function started(r: Room, id: string, ...more: string[]) {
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

test('start creates a branch and a worktree, claims the paths and takes the task', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask(['src/api/**', 'docs/api.md']);
  const result = await started(r, id);
  const path = worktreeOf(r, id);
  assert.equal(result.branch, `koala/${id}`);
  assert.equal(result.worktree, path);
  assert.ok(result.worktreeCreated && result.branchCreated);
  assert.ok(r.git(['show-ref', '--verify', `refs/heads/koala/${id}`]).ok);
  assert.equal(r.git(['symbolic-ref', '--short', 'HEAD'], path).out, `koala/${id}`);
  // The main worktree is left alone.
  assert.equal(r.git(['symbolic-ref', '--short', 'HEAD']).out, 'main');
  const [lease] = await r.leases();
  assert.deepEqual(lease?.globs, ['src/api/**', 'docs/api.md']);
  assert.equal(lease?.taskId, id);
  assert.equal(lease?.memberId, r.me);
  const after = await r.task(id);
  assert.equal(after.state, 'in-progress');
  assert.equal(after.assigneeId, r.me);
  assert.equal(after.branch, `koala/${id}`);

  const text = await r.koala(['task', 'start', id]);
  assert.equal(text.exit, 0, text.stderr);
  assert.match(text.stdout, /already there/);
  assert.match(text.stdout, /never commits, pushes or merges/);
});

test('start uses --path only when the task names no paths', async (t) => {
  const r = await room(t);
  const bare = await r.newTask([]);
  const none = await r.koala(['task', 'start', bare.id]);
  assert.equal(none.exit, 2);
  assert.match(none.stderr, /names no paths[\s\S]*--path <glob>/);
  sentenceAndNext(none.stderr);

  const result = await started(r, bare.id, '--path', 'lib/a/**', '--path', 'lib/b.ts');
  assert.deepEqual(result.lease.globs, ['lib/a/**', 'lib/b.ts']);

  const named = await r.newTask(['src/**']);
  const both = await r.koala(['task', 'start', named.id, '--path', 'other/**']);
  assert.equal(both.exit, 2);
  assert.match(both.stderr, /already names its paths/);
  sentenceAndNext(both.stderr);
  assert.equal((await r.leases()).length, 1, 'nothing more was claimed');
});

test('start reuses a branch that exists and refuses a folder that is in the way', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  assert.ok(r.git(['branch', `koala/${id}`]).ok);
  const result = await started(r, id);
  assert.ok(result.worktreeCreated);
  assert.equal(result.branchCreated, false);

  const blocked = await r.newTask(['lib/**']);
  mkdirSync(worktreeOf(r, blocked.id));
  writeFileSync(join(worktreeOf(r, blocked.id), 'mine.txt'), 'keep');
  const taken = await r.koala(['task', 'start', blocked.id]);
  assert.equal(taken.exit, 1);
  assert.match(taken.stderr, /already exists[\s\S]*--worktree <path>/);
  sentenceAndNext(taken.stderr);
  assert.ok(!r.git(['show-ref', '--verify', `refs/heads/koala/${blocked.id}`]).ok);
  assert.equal((await r.leases()).length, 1, 'no claim was made');
  assert.equal((await r.task(blocked.id)).assigneeId, null);

  const elsewhere = await r.koala(['task', 'start', id, '--worktree', join(r.box.root, 'another')]);
  assert.equal(elsewhere.exit, 1);
  assert.match(elsewhere.stderr, /already checked out in/);
  assert.ok(!existsSync(join(r.box.root, 'another')));
});

test('start gives back its claim and branch when git cannot make the worktree', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const locked = join(r.box.root, 'locked');
  mkdirSync(locked, { mode: 0o555 });
  // Nothing can be written in it, so the sandbox can still remove it.
  const result = await r.koala(['task', 'start', id, '--worktree', join(locked, 'tree')]);
  assert.equal(result.exit, 1);
  assert.match(result.stderr, /Git could not create a worktree[\s\S]*Nothing it made is left/);
  sentenceAndNext(result.stderr);
  assert.deepEqual(await r.leases(), [], 'the claim was given back');
  assert.ok(
    !r.git(['show-ref', '--verify', `refs/heads/koala/${id}`]).ok,
    'the new branch is gone',
  );
  const after = await r.task(id);
  assert.equal(after.state, 'open', 'the task was given back');
  assert.equal(after.assigneeId, null);
  assert.equal(after.branch, null);
});

test('start refuses tasks that are closed, taken by someone else, or in a state it does not know', async (t) => {
  const r = await room(t);
  const done = await r.newTask();
  assert.ok(
    (await r.other.call('PATCH /v1/tasks/{id}', { id: done.id, body: { state: 'done' } })).ok,
  );
  const closed = await r.koala(['task', 'start', done.id]);
  assert.equal(closed.exit, 1);
  assert.match(closed.stderr, /is done, so it was not started/);
  sentenceAndNext(closed.stderr);

  const theirs = await r.newTask(['lib/**']);
  const assign = { assigneeId: r.otherId, expectedAssigneeId: null };
  assert.ok((await r.other.call('PATCH /v1/tasks/{id}', { id: theirs.id, body: assign })).ok);
  const taken = await r.koala(['task', 'start', theirs.id]);
  assert.equal(taken.exit, 1);
  assert.match(taken.stderr, /assigned to another member/);
  sentenceAndNext(taken.stderr);

  const missing = await r.koala(['task', 'start', 't_nothing']);
  assert.equal(missing.exit, 1);
  assert.match(missing.stderr, /There is no task/);
  sentenceAndNext(missing.stderr);

  // A newer room could send a state this koala does not know, or leave a field out.
  const odd = await r.newTask(['odd/**']);
  let rewrite: (task: Record<string, unknown>) => void = () => {};
  r.intercept((method, path) =>
    isTaskList(method, path)
      ? rewriteTasks((item) => {
          if (item['id'] === odd.id) rewrite(item);
        })
      : undefined,
  );
  rewrite = (item) => {
    item['state'] = 'paused';
  };
  const unknown = await r.koala(['task', 'start', odd.id]);
  assert.equal(unknown.exit, 1);
  assert.match(unknown.stderr, /state this koala does not know/);
  sentenceAndNext(unknown.stderr);
  rewrite = (item) => {
    delete item['assigneeId'];
  };
  const unreadable = await r.koala(['task', 'start', odd.id]);
  assert.equal(unreadable.exit, 1);
  assert.match(unreadable.stderr, /cannot read/);
  sentenceAndNext(unreadable.stderr);
  for (const id of [done.id, theirs.id, odd.id]) {
    assert.ok(!existsSync(worktreeOf(r, id)));
  }
  assert.deepEqual(await r.leases(), []);
});

/** Refs of the repository and of its remote, which `finish` must leave as they are. */
function refs(r: Room, remote: string) {
  return {
    local: r.git(['for-each-ref', '--format=%(refname) %(objectname)']).out,
    remote: r.git(['for-each-ref', '--format=%(refname) %(objectname)'], remote).out,
  };
}

function withRemote(r: Room) {
  const remote = join(r.box.root, 'remote.git');
  assert.ok(r.git(['init', '--quiet', '--bare', remote]).ok);
  assert.ok(r.git(['remote', 'add', 'origin', remote]).ok);
  assert.ok(r.git(['push', '--quiet', 'origin', 'main']).ok);
  return remote;
}

const commit = (r: Room, cwd: string, message: string) =>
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

test('finish stores a handoff and releases the claims, and never commits or pushes', async (t) => {
  const r = await room(t);
  const remote = withRemote(r);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  writeFileSync(join(path, 'tracked.txt'), 'committed\n');
  assert.ok(r.git(['add', 'tracked.txt'], path).ok);
  commit(r, path, 'Add the endpoint');
  writeFileSync(join(path, 'draft.txt'), 'not committed');
  writeFileSync(join(path, 'tracked.txt'), 'changed, not committed\n');
  writeFileSync(join(path, 'staged.txt'), 'staged');
  assert.ok(r.git(['add', 'staged.txt'], path).ok);
  const status = r.git(['status', '--porcelain'], path).out;
  const unrelated = await r.koala(['task', 'start', (await r.newTask(['lib/**'])).id, '--json']);
  assert.equal(unrelated.exit, 0, unrelated.stdout);
  const before = refs(r, remote);
  const head = r.git(['rev-parse', 'HEAD'], path).out;

  const result = await r.koala(
    [
      'task',
      'finish',
      '--done',
      'The endpoint works.',
      '--remaining',
      'Tests.',
      '--questions',
      '',
      '--yes',
      '--json',
    ],
    { cwd: path },
  );
  assert.equal(result.exit, 0, result.stdout);
  const value = JSON.parse(result.stdout) as { released: string[]; uncommitted: number };
  assert.equal(value.uncommitted, 3);
  assert.equal(value.released.length, 1);

  const [handoff] = await r.handoffs();
  assert.equal(handoff?.taskId, id);
  assert.equal(handoff?.done, 'The endpoint works.');
  assert.equal(handoff?.remaining, 'Tests.');
  assert.equal(handoff?.openQuestions, '');
  assert.equal(handoff?.branch, `koala/${id}`);
  assert.equal(handoff?.commit, head);
  assert.equal(handoff?.worktree, `repo-${id}`);
  assert.deepEqual(handoff?.to, { memberId: r.me, client: null });
  assert.equal(handoff?.draftedBy, 'member');
  assert.deepEqual(handoff?.leaseIds, []);

  // Only this task's claim went. The other task's claim is still there.
  const left = await r.leases();
  assert.equal(left.length, 1);
  assert.notEqual(left[0]?.taskId, id);

  assert.deepEqual(refs(r, remote), before, 'no ref changed, here or on the remote');
  assert.equal(r.git(['rev-parse', 'HEAD'], path).out, head);
  // Changed, staged and untracked files are all as they were.
  assert.equal(r.git(['status', '--porcelain'], path).out, status);
  assert.match(status, /\?\? draft\.txt/);
  assert.match(status, /^ M tracked\.txt$/m);
  assert.match(status, /^A {2}staged\.txt$/m);
  assert.equal(readFileSync(join(path, 'tracked.txt'), 'utf8'), 'changed, not committed\n');
});

test('finish opens the editor on a prepared draft, and stops when Done is empty', async (t) => {
  const r = await room(t);
  const remote = withRemote(r);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  commit(r, path, 'Wire the route');
  const before = refs(r, remote);

  const editor = join(r.box.root, 'editor');
  const seen = join(r.box.root, 'seen.txt');
  const writeEditor = (body: string) => {
    writeFileSync(
      editor,
      `#!${process.execPath}\nconst fs = require('node:fs');\nconst file = process.argv[2];\nfs.copyFileSync(file, ${JSON.stringify(seen)});\nconst text = fs.readFileSync(file, 'utf8');\nfs.writeFileSync(file, ${body});\n`,
    );
    chmodSync(editor, 0o755);
  };
  const env = { ...r.box.env, EDITOR: editor };
  const asked: string[] = [];
  const ask = async (question: string) => {
    asked.push(question);
    return 'y';
  };

  writeEditor(`text.replace('[Done]\\n', '[Done]\\n')`);
  const empty = await r.koala(['task', 'finish'], { cwd: path, env, ask });
  assert.equal(empty.exit, 2);
  assert.match(empty.stderr, /nothing under Done/);
  sentenceAndNext(empty.stderr);
  assert.equal((await r.leases()).length, 1, 'the claim is kept');
  assert.deepEqual(await r.handoffs(), []);

  writeEditor(
    `text.replace('[Done]\\n', '[Done]\\n# a note that is left out\\nThe route is wired.\\n').replace('[Open questions]\\n', '[Open questions]\\nWhich port?\\n')`,
  );
  const result = await r.koala(['task', 'finish'], { cwd: path, env, ask });
  assert.equal(result.exit, 0, result.stderr);
  const prepared = readFileSync(seen, 'utf8');
  assert.match(prepared, new RegExp(`# Handoff for task ${id}`));
  assert.match(prepared, /# Claims released after: src\/api\/\*\*/);
  assert.match(prepared, /Wire the route/);
  assert.match(
    asked.at(-1) ?? '',
    /Done: The route is wired\.[\s\S]*Store this handoff and release 1 claim/,
  );
  const [handoff] = await r.handoffs();
  assert.equal(handoff?.done, 'The route is wired.');
  assert.equal(handoff?.remaining, '');
  assert.equal(handoff?.openQuestions, 'Which port?');
  assert.deepEqual(await r.leases(), []);
  assert.deepEqual(refs(r, remote), before);
});

test('finish needs the text or a terminal, and keeps everything when the member says no', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;

  // An editor is opened only for someone at a terminal, so a script never hangs in one.
  const marker = join(r.box.root, 'editor-ran');
  const editor = join(r.box.root, 'editor');
  writeFileSync(editor, `#!/bin/sh\ntouch '${marker}'\n`);
  chmodSync(editor, 0o755);
  const unasked = await r.koala(['task', 'finish', '--yes'], {
    cwd: path,
    env: { ...r.box.env, EDITOR: editor },
  });
  assert.equal(unasked.exit, 2);
  assert.match(unasked.stderr, /--done/);
  sentenceAndNext(unasked.stderr);
  assert.ok(!existsSync(marker), 'no editor was opened');

  const answers = ['Half of it.', '', '', 'n'];
  const no = await r.koala(['task', 'finish'], {
    cwd: path,
    ask: async () => answers.shift() ?? null,
  });
  assert.equal(no.exit, 0, no.stderr);
  assert.match(no.stdout, /Nothing was stored/);
  assert.equal((await r.leases()).length, 1);
  assert.deepEqual(await r.handoffs(), []);

  const elsewhere = await r.koala([
    'task',
    'finish',
    '--done',
    'x',
    '--remaining',
    '',
    '--questions',
    '',
    '--yes',
  ]);
  assert.equal(elsewhere.exit, 1);
  assert.match(elsewhere.stderr, /No task of yours uses the branch `main`/);
  sentenceAndNext(elsewhere.stderr);

  const wrong = await r.koala([
    'task',
    'finish',
    id,
    '--done',
    'x',
    '--remaining',
    '',
    '--questions',
    '',
    '--yes',
  ]);
  assert.equal(wrong.exit, 1);
  assert.match(wrong.stderr, /this worktree is not/);
  sentenceAndNext(wrong.stderr);
  assert.deepEqual(await r.handoffs(), []);

  const released = await r.koala(['task', 'finish', id, '--release-only']);
  assert.equal(released.exit, 0, released.stderr);
  assert.deepEqual(await r.leases(), []);
  assert.deepEqual(await r.handoffs(), []);
});

test('an agent session is refused before anything changes', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  for (const marker of ['CLAUDE_CODE_SESSION_ID', 'CLAUDECODE', 'CODEX_THREAD_ID']) {
    const env = { ...r.box.env, [marker]: 's_agent' };
    for (const args of [
      ['task', 'start', id],
      ['task', 'finish', id, '--release-only'],
    ]) {
      const result = await r.koala([...args, '--json'], { env });
      assert.equal(result.exit, 1, `${marker} ${args[1]}`);
      const body = JSON.parse(result.stdout) as { code: string; params: { reason: string } };
      assert.equal(body.code, 'roleDenied');
      assert.equal(body.params.reason, 'person-only');
    }
  }
  assert.ok(!existsSync(worktreeOf(r, id)));
  assert.ok(!r.git(['show-ref', '--verify', `refs/heads/koala/${id}`]).ok);
  assert.deepEqual(await r.leases(), []);
  assert.equal((await r.task(id)).assigneeId, null);
});

test('usage errors say what to run', async (t) => {
  const r = await room(t);
  for (const args of [['task'], ['task', 'start'], ['task', 'stop']]) {
    const result = await r.koala(args);
    assert.equal(result.exit, 2);
    assert.match(result.stderr, /koala task start <task>/);
    sentenceAndNext(result.stderr);
  }
  const bad = await r.koala(['task', 'start', (await r.newTask()).id, '--branch', 'a..b']);
  assert.equal(bad.exit, 2);
  assert.match(bad.stderr, /cannot be a git branch name/);
  sentenceAndNext(bad.stderr);
});

test('the draft parser keeps the three parts and nothing else', () => {
  assert.deepEqual(parseDraft('# note\n[Done]\nA\n\n[Remaining]\n[Open questions]\n#x\nB\n'), {
    done: 'A',
    remaining: '',
    questions: 'B',
  });
  assert.equal(parseDraft('stray\n[Done]\nA\n[Remaining]\n[Open questions]\n'), undefined);
  assert.equal(parseDraft('[Done]\nA\n[Remaining]\n'), undefined);
  assert.equal(parseDraft('[Done]\nA\n[Done]\n[Remaining]\n[Open questions]\n'), undefined);
});

// -- What a failed start leaves, and what it reports ---------------------------------------------

/** Makes the room unreachable for the requests `when` picks, and passes the rest on. */
function cutOff(r: Room, when: (path: string, method: string) => boolean) {
  r.intercept((method, path) => (when(path, method) ? 'drop' : undefined));
  return () => r.intercept();
}

/** A folder nothing can be made in. The sandbox can still remove it, as it stays empty. */
function lockedFolder(r: Room) {
  const locked = join(r.box.root, 'locked');
  mkdirSync(locked, { mode: 0o555 });
  return join(locked, 'tree');
}

test('start refuses a worktree whose folder was deleted, and names the fix', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  rmSync(path, { recursive: true, force: true });
  const gone = await r.koala(['task', 'start', id]);
  assert.equal(gone.exit, 1, gone.stdout);
  assert.match(gone.stderr, /folder is gone[\s\S]*git worktree prune/);
  sentenceAndNext(gone.stderr);
  assert.doesNotMatch(gone.stdout, /already there/);
  // Asked for another folder, the branch is still taken by the entry whose folder is gone.
  const another = join(r.box.root, 'another');
  const moved = await r.koala(['task', 'start', id, '--worktree', another]);
  assert.equal(moved.exit, 1, moved.stdout);
  assert.ok(moved.stderr.includes(`worktree at \`${path}\`, but its folder is gone`), moved.stderr);
  sentenceAndNext(moved.stderr);
  assert.ok(!existsSync(another));

  assert.ok(r.git(['worktree', 'prune']).ok);
  const again = await started(r, id);
  assert.ok(again.worktreeCreated);
  assert.equal(again.branchCreated, false);
  assert.ok(existsSync(path));
});

test('start keeps a claim it did not make when git fails', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const before = await r.koala(['claim', 'src/api/**', '--json']);
  assert.equal(before.exit, 0, before.stdout);
  const [held] = await r.leases();
  assert.ok(held);
  const result = await r.koala(['task', 'start', id, '--worktree', lockedFolder(r)]);
  assert.equal(result.exit, 1);
  assert.match(result.stderr, /Nothing it made is left/);
  assert.deepEqual(
    (await r.leases()).map(({ id: lease }) => lease),
    [held.id],
    'the claim held before is kept',
  );
  assert.equal((await r.task(id)).assigneeId, null);
});

test('start gives the task back when the claim is refused', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  assert.ok((await r.other.call('POST /v1/leases', { body: { globs: ['src/api/**'] } })).ok);
  const result = await r.koala(['task', 'start', id]);
  assert.equal(result.exit, 1, result.stderr);
  assert.match(result.stderr, /member-two holds `src\/api\/\*\*`/);
  const after = await r.task(id);
  assert.equal(after.state, 'open');
  assert.equal(after.assigneeId, null);
  assert.equal(after.branch, null);
  assert.ok(!existsSync(worktreeOf(r, id)));
  assert.ok(!r.git(['show-ref', '--verify', `refs/heads/koala/${id}`]).ok);
});

test('start says exactly what it could not undo, and starting again sets it right', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  // The room goes away after the claim, so neither the claim nor the task can be given back.
  let claimed = false;
  const restore = cutOff(r, (url, method) => {
    if (method === 'POST' && url.includes('/v1/leases')) claimed = true;
    return claimed && (method === 'DELETE' || method === 'PATCH');
  });
  const result = await r.koala(['task', 'start', id, '--worktree', lockedFolder(r)]);
  restore();
  assert.equal(result.exit, 1);
  sentenceAndNext(result.stderr);
  const [lease] = await r.leases();
  assert.ok(lease);
  const [message = '', next = ''] = result.stderr.split('\n');
  assert.match(message, /Git could not create a worktree/);
  assert.match(message, new RegExp(`Not undone: your claim \`${lease.id}\``));
  assert.match(
    message,
    /still in progress and assigned to you, with the branch `koala\/[^`]+`, which does not exist/,
  );
  assert.match(next, /koala task start .* again when the room can be reached/);
  const left = await r.task(id);
  assert.equal(left.assigneeId, r.me);
  assert.equal(left.state, 'in-progress');
  assert.ok(!r.git(['show-ref', '--verify', `refs/heads/koala/${id}`]).ok);

  const again = await started(r, id);
  assert.ok(again.worktreeCreated && again.branchCreated);
  assert.equal(again.lease.id, lease.id);
});

test('start reports a claim it could not give back, and keeps a branch with commits', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const branch = `koala/${id}`;
  // A branch with its own commit appears while the task is being taken, so `worktree add -b` fails.
  let other = '';
  r.intercept((method) => {
    if (method === 'DELETE') return 'drop';
    if (method === 'PATCH' && other === '') {
      const tree = r.git(['rev-parse', 'HEAD^{tree}']).out;
      other = r.git([
        ...['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'],
        ...['commit-tree', tree, '-p', 'HEAD', '-m', 'their work'],
      ]).out;
      assert.ok(r.git(['branch', branch, other]).ok);
    }
    return undefined;
  });
  const result = await r.koala(['task', 'start', id]);
  r.intercept();
  assert.equal(result.exit, 1);
  sentenceAndNext(result.stderr);
  assert.equal(r.git(['rev-parse', branch]).out, other, 'their commit is kept');
  const [lease] = await r.leases();
  assert.ok(lease);
  assert.match(result.stderr, new RegExp(`the branch \`${branch}\` is still there`));
  assert.match(result.stderr, new RegExp(`your claim \`${lease.id}\`[^;]* is still held`));
  assert.match(result.stderr, /git branch -d[\s\S]*koala release/);
});

test('start names a worktree git made before a hook failed, and keeps it', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const hooks = join(r.box.root, 'hooks');
  mkdirSync(hooks);
  writeFileSync(join(hooks, 'post-checkout'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(hooks, 'post-checkout'), 0o755);
  assert.ok(r.git(['config', 'core.hooksPath', hooks]).ok);
  const result = await r.koala(['task', 'start', id]);
  assert.equal(result.exit, 1);
  sentenceAndNext(result.stderr);
  const path = worktreeOf(r, id);
  assert.ok(existsSync(path));
  assert.ok(result.stderr.includes(`checked out in \`${path}\``), result.stderr);
  assert.match(result.stderr, /your claim and task .* are kept[\s\S]*git worktree remove/);
  assert.equal((await r.leases()).length, 1);
  assert.equal((await r.task(id)).assigneeId, r.me);

  assert.ok(r.git(['config', '--unset', 'core.hooksPath']).ok);
  const again = await started(r, id);
  assert.equal(again.worktreeCreated, false);
});

test('of two starts at once, one wins and keeps its claim', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  // Both read the task before either takes it.
  let reads = 0;
  let release: () => void = () => {};
  const bothRead = new Promise<void>((done) => {
    release = done;
  });
  r.intercept(async (method, path) => {
    if (isTaskList(method, path) && ++reads === 2) release();
    if (method === 'PATCH') await bothRead;
    return undefined;
  });
  const results = await Promise.all([
    r.koala(['task', 'start', id]),
    r.koala(['task', 'start', id]),
  ]);
  r.intercept();
  const exits = results.map(({ exit }) => exit).sort();
  assert.deepEqual(exits, [0, 1], JSON.stringify(results));
  const winner = results.find(({ exit }) => exit === 0);
  const loser = results.find(({ exit }) => exit === 1);
  assert.match(winner?.stdout ?? '', /Claimed: src\/api\/\*\*/);
  // The loser stops when it tries to take the task, before it has claimed anything.
  assert.match(loser?.stderr ?? '', /member-one already has this task/);
  assert.doesNotMatch(loser?.stderr ?? '', /Not undone/);
  const leases = await r.leases();
  assert.equal(leases.length, 1, 'the claim the winner reported is there');
  assert.equal(leases[0]?.taskId, id);
  assert.ok(existsSync(worktreeOf(r, id)));
});

test('start prints a title with control characters as plain text', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  r.intercept((method, path) =>
    isTaskList(method, path)
      ? rewriteTasks((item) => {
          item['title'] = 'Add\u001b[31m the\nendpoint';
        })
      : undefined,
  );
  const result = await r.koala(['task', 'start', id]);
  r.intercept();
  assert.equal(result.exit, 0, result.stderr);
  assert.ok(!result.stdout.includes('\u001b'), 'no escape code is printed');
  assert.match(result.stdout, new RegExp(`^Started task ${id}: Add\\[31m theendpoint$`, 'm'));
});

// -- What finish releases ------------------------------------------------------------------------

test("finish releases a claim handed over to the member, and never another member's", async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const given = await r.other.call('POST /v1/leases', {
    body: { globs: ['src/api/**'], taskId: id },
  });
  assert.ok(given.ok);
  const handed = await r.other.call('POST /v1/handoffs', {
    body: {
      to: { memberId: r.me, client: null },
      draftedBy: 'member',
      confirmedByMember: true,
      done: 'Half of it.',
      remaining: 'The rest.',
      openQuestions: '',
      taskId: id,
      leaseIds: [given.value.id],
    },
  });
  assert.ok(handed.ok);
  const mine = await started(r, id);
  assert.equal(mine.lease.id, given.value.id, 'start renews the claim handed over');
  assert.equal(mine.lease.memberId, r.otherId);
  assert.equal(mine.lease.reservedFor, r.me);
  // The other member also claims a path for this task, which is theirs alone.
  const theirs = await r.other.call('POST /v1/leases', {
    body: { globs: ['docs/**'], taskId: id },
  });
  assert.ok(theirs.ok);

  // The giver has nothing of this task's to release.
  const giver = await r.theirs(['task', 'finish', id, '--release-only']);
  assert.equal(giver.exit, 0, giver.stderr);
  assert.match(giver.stdout, /Released: docs\/\*\*/);
  assert.deepEqual(
    (await r.leases()).map(({ id: lease }) => lease),
    [given.value.id],
    'the claim handed over is kept for its new holder',
  );
  assert.ok(
    (await r.other.call('POST /v1/leases', { body: { globs: ['docs/**'], taskId: id } })).ok,
  );

  const result = await r.koala(['task', 'finish', id, '--release-only']);
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stdout, /Released: src\/api\/\*\*$/m);
  const left = await r.leases();
  assert.deepEqual(
    left.map(({ globs }) => globs),
    [['docs/**']],
    "only the other member's own claim is left",
  );
});

test('finish says so when a claim could not be released', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  const restore = cutOff(r, (_url, method) => method === 'DELETE');
  const result = await r.koala(['task', 'finish', '--release-only'], { cwd: path });
  restore();
  assert.equal(result.exit, 1, result.stdout);
  assert.match(result.stderr, /could not release 1 of your claims for task .* still held/);
  sentenceAndNext(result.stderr);
  assert.equal((await r.leases()).length, 1);
});

test('finish refuses to guess between two tasks on one branch', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  const twin = await r.newTask(['lib/**']);
  const body = { branch: `koala/${id}`, assigneeId: r.me, expectedAssigneeId: null };
  assert.ok((await r.other.call('PATCH /v1/tasks/{id}', { id: twin.id, body })).ok);
  const result = await r.koala(
    ['task', 'finish', '--done', 'x', '--remaining', '', '--questions', '', '--yes'],
    { cwd: path },
  );
  assert.equal(result.exit, 1);
  assert.match(result.stderr, /More than one task of yours uses the branch/);
  sentenceAndNext(result.stderr);
  assert.deepEqual(await r.handoffs(), []);
  assert.equal((await r.leases()).length, 1);
});

test('finish offers the draft kept from an earlier try', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  const editor = join(r.box.root, 'editor');
  const seen = join(r.box.root, 'seen.txt');
  const writeEditor = (body: string) => {
    writeFileSync(
      editor,
      `#!${process.execPath}\nconst fs = require('node:fs');\nconst file = process.argv[2];\nfs.copyFileSync(file, ${JSON.stringify(seen)});\n${body}\n`,
    );
    chmodSync(editor, 0o755);
  };
  const env = { ...r.box.env, EDITOR: editor };
  const ask = async () => 'y';

  writeEditor(
    `fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('[Done]\\n', '[Done]\\nWritten on the first try.\\n'));\nprocess.exit(1);`,
  );
  const failed = await r.koala(['task', 'finish'], { cwd: path, env, ask });
  assert.equal(failed.exit, 1);
  assert.match(failed.stderr, /editor stopped with an error/);

  writeEditor('');
  const result = await r.koala(['task', 'finish'], { cwd: path, env, ask });
  assert.equal(result.exit, 0, result.stderr);
  assert.match(readFileSync(seen, 'utf8'), /Written on the first try\./);
  const [handoff] = await r.handoffs();
  assert.equal(handoff?.done, 'Written on the first try.');
});
