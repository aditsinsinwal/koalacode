/**
 * KC-240. `koala task start` and `koala task finish` against a real loopback room.
 *
 * Purity: I/O. Temporary repositories, a bare remote, a fake editor and a room started in-process.
 * Reads: synthetic tasks, git state in the sandbox and the room's replies.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  const koala = commands(box);
  const made = await koala([
    'init',
    ...['--server', server.url, '--setup-code', server.setupCode, '--name', 'sample'],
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
  assert.match(result.stderr, /Git could not create a worktree/);
  sentenceAndNext(result.stderr);
  assert.deepEqual(await r.leases(), [], 'the claim was given back');
  assert.ok(
    !r.git(['show-ref', '--verify', `refs/heads/koala/${id}`]).ok,
    'the new branch is gone',
  );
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
  const send = globalThis.fetch;
  let rewrite: (task: Record<string, unknown>) => void = () => {};
  t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    const response = await send(...args);
    if (!String(args[0]).includes('/v1/tasks') || args[1]?.method !== 'GET') return response;
    const body = (await response.json()) as { items: Record<string, unknown>[] };
    for (const item of body.items) if (item['id'] === odd.id) rewrite(item);
    return new Response(JSON.stringify(body), { status: 200 });
  });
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
  commit(r, path, 'Add the endpoint');
  writeFileSync(join(path, 'draft.txt'), 'not committed');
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
  assert.equal(value.uncommitted, 1);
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
  assert.match(r.git(['status', '--porcelain'], path).out, /\?\? draft\.txt/);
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
