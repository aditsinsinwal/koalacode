/**
 * KC-240. `koala task start`: taking a task, claiming its paths and making its worktree. A real
 * loopback room.
 *
 * Purity: I/O. Temporary repositories and a room started in-process, through `task-room.ts`.
 * Reads: synthetic tasks, git state in the sandbox and the room's replies.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import type { Lease } from '@koalacode/core';
import {
  cutOff,
  isTaskList,
  rewriteTasks,
  room,
  sentenceAndNext,
  started,
  worktreeOf,
} from './task-room.ts';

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
  // The main worktree is left alone, and the new one starts at its commit with nothing committed.
  assert.equal(r.git(['symbolic-ref', '--short', 'HEAD']).out, 'main');
  assert.equal(r.git(['rev-parse', 'HEAD'], path).out, r.git(['rev-parse', 'HEAD']).out);
  assert.equal(r.git(['status', '--porcelain'], path).out, '');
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

test('of two starts at once, one wins and keeps its claim', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  // Both read the task before either takes it. A read is counted when the room has answered it, so
  // neither can see the task the other took.
  let reads = 0;
  let release: () => void = () => {};
  const bothRead = new Promise<void>((done) => {
    release = done;
  });
  r.intercept(async (method, path) => {
    if (method === 'PATCH') await bothRead;
    if (!isTaskList(method, path)) return undefined;
    return (body) => {
      if (++reads === 2) release();
      return body;
    };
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
  assert.doesNotMatch(loser?.stderr ?? '', /Done so far/);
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
  const shown = String.raw`Add\u{1b}[31m the\u{a}endpoint`;
  assert.ok(result.stdout.includes(`Started task ${id}: ${shown}\n`), result.stdout);
});

test("start prints the claim's end time as plain text", async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  r.intercept((method, path) =>
    method === 'POST' && path.startsWith('/v1/leases')
      ? (body) => JSON.stringify({ ...JSON.parse(body), expiresAt: '2030\u001b[31m\nlater' })
      : undefined,
  );
  const result = await r.koala(['task', 'start', id]);
  r.intercept();
  assert.equal(result.exit, 0, result.stderr);
  assert.ok(!result.stdout.includes('\u001b'), 'no escape code is printed');
  const shown = String.raw`2030\u{1b}[31m\u{a}later`;
  assert.ok(
    result.stdout.includes(`Claimed: src/api/** until ${shown}, kept for you`),
    result.stdout,
  );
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

test('start sets a task already yours in progress, and says a lost answer may have', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const body = { assigneeId: r.me, expectedAssigneeId: null };
  assert.ok((await r.other.call('PATCH /v1/tasks/{id}', { id, body })).ok);
  assert.equal((await r.task(id)).state, 'open');

  // The change is made, and only its answer is lost.
  r.intercept((method) => (method === 'PATCH' ? () => '' : undefined));
  const lost = await r.koala(['task', 'start', id]);
  r.intercept();
  assert.equal(lost.exit, 3, lost.stdout);
  sentenceAndNext(lost.stderr);
  assert.ok(
    lost.stderr.includes(
      `Done: task \`${id}\` was already yours; nothing was claimed; git made no worktree. As the room's answer was lost, this start may have set it in progress, on the branch \`koala/${id}\`.`,
    ),
    lost.stderr,
  );
  assert.match(lost.stderr, /^Run the same command again to carry on, or see `koala status`\.$/m);
  assert.doesNotMatch(lost.stderr, /given to you|give-back|koala release|git worktree remove/);

  // Set back to open, the same start carries on, and the task stays this member's.
  const reopen = { state: 'open' as const, assigneeId: r.me, expectedAssigneeId: r.me };
  assert.ok((await r.other.call('PATCH /v1/tasks/{id}', { id, body: reopen })).ok);
  const result = await started(r, id);
  assert.ok(result.worktreeCreated);
  const after = await r.task(id);
  assert.equal(after.assigneeId, r.me);
  assert.equal(after.state, 'in-progress');
});

test('start never moves a claim the member holds for other work', async (t) => {
  const r = await room(t);
  const first = await r.newTask(['src/**']);
  const held = await started(r, first.id);
  // A plain claim, as `koala claim` makes, though on two paths.
  const plain = await r.client.call('POST /v1/leases', { body: { globs: ['lib/**', 'docs/**'] } });
  assert.ok(plain.ok);
  const shape = (leases: Lease[]) => leases.map(({ id, globs, taskId }) => ({ id, globs, taskId }));
  const before = shape(await r.leases());

  // The room moves only a claim with exactly the same paths, so only those are refused.
  for (const globs of [['src/**'], ['docs/**', 'lib/**']]) {
    const second = await r.newTask(globs);
    const result = await r.koala(['task', 'start', second.id]);
    assert.equal(result.exit, 1, result.stdout);
    sentenceAndNext(result.stderr);
    assert.match(
      result.stderr,
      /is not for task .*, and starting it would move that claim to this task/,
    );
    assert.match(result.stderr, /If no one works under that claim any more, run `koala release l_/);
    assert.equal((await r.task(second.id)).assigneeId, null, 'the task is not taken');
    assert.ok(!existsSync(worktreeOf(r, second.id)));
  }
  assert.deepEqual(shape(await r.leases()), before);
  assert.equal(held.lease.taskId, first.id);

  // Paths that only overlap get a claim of their own, and the other claims stay as they were.
  for (const globs of [['src/api/**'], ['lib/**'], ['docs/**', 'more/**'], ['src/**', 'x/**']]) {
    const second = await r.newTask(globs);
    const result = await started(r, second.id);
    assert.deepEqual(result.lease.globs, globs);
  }
  const after = shape(await r.leases());
  for (const lease of before) assert.ok(after.some((found) => isDeepStrictEqual(found, lease)));
});

test("start leaves alone a claim the member's agent made without a task", async (t) => {
  const r = await room(t);
  const { id } = await r.newTask(['q/**']);
  const first = await started(r, id);
  // The member's agent, working in the worktree, claims a file in it without naming the task.
  const sessionId = 'agent-session-01';
  const registered = await r.client.call('POST /v1/sessions', {
    body: { sessionId, client: 'claude-code', model: 'unknown', worktree: null, branch: null },
  });
  assert.ok(registered.ok, JSON.stringify(registered));
  const agent = await r.koala(['claim', 'q/one.ts', '--json'], {
    env: { ...r.box.env, CLAUDE_CODE_SESSION_ID: sessionId },
  });
  assert.equal(agent.exit, 0, agent.stderr);
  const theirs = (await r.leases()).find((lease) => lease.id !== first.lease.id);
  assert.ok(theirs);
  assert.ok(theirs.holder.startsWith('agent:'), JSON.stringify(theirs));
  assert.equal(theirs.taskId, null);

  // The room itself refuses while the agent holds a file, and says so. koala never calls the agent's
  // claim other work, nor offers to release it.
  const again = await r.koala(['task', 'start', id]);
  assert.equal(again.exit, 1, again.stdout);
  sentenceAndNext(again.stderr);
  assert.match(again.stderr, /using Claude Code\) holds `q\/one\.ts`/);
  assert.doesNotMatch(again.stderr, /not for task|other work|koala release/);
  const kept = (await r.leases()).find((lease) => lease.id === theirs.id);
  assert.deepEqual(kept?.globs, ['q/one.ts'], 'the agent keeps its claim');

  // An agent's claim on exactly the task's paths, kept for the member when its session ended, is not
  // other work: the room takes it up under the task, and the start goes on.
  const { id: next } = await r.newTask(['w/**']);
  const later = 'agent-session-02';
  const session = await r.client.call('POST /v1/sessions', {
    body: {
      sessionId: later,
      client: 'claude-code',
      model: 'unknown',
      worktree: null,
      branch: null,
    },
  });
  assert.ok(session.ok, JSON.stringify(session));
  const claimed = await r.agent(later).call('POST /v1/leases', { body: { globs: ['w/**'] } });
  assert.ok(claimed.ok, JSON.stringify(claimed));
  const ended = await r
    .agent(later)
    .call('POST /v1/sessions/{id}/end', { id: later, body: { leases: 'pending' } });
  assert.ok(ended.ok, JSON.stringify(ended));
  const kept2 = (await r.leases()).find((lease) => lease.id === claimed.value.id);
  assert.equal(kept2?.state, 'pending');
  assert.equal(kept2?.taskId, null);
  const taken = await started(r, next);
  assert.equal(taken.lease.id, claimed.value.id);
  assert.equal(taken.lease.taskId, next);
});

test('start never moves a plain claim another member handed over', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask(['h/**']);
  const given = await r.other.call('POST /v1/leases', { body: { globs: ['h/**'] } });
  assert.ok(given.ok);
  const handed = await r.other.call('POST /v1/handoffs', {
    body: {
      to: { memberId: r.me, client: null },
      draftedBy: 'member',
      confirmedByMember: true,
      done: 'Half of it.',
      remaining: 'The rest.',
      openQuestions: '',
      leaseIds: [given.value.id],
    },
  });
  assert.ok(handed.ok, JSON.stringify(handed));
  const [kept] = await r.leases();
  assert.equal(kept?.reservedFor, r.me);
  assert.equal(kept?.taskId, null);

  const result = await r.koala(['task', 'start', id]);
  assert.equal(result.exit, 1, result.stdout);
  sentenceAndNext(result.stderr);
  assert.match(result.stderr, /is not for task .*, and starting it would move that claim/);
  assert.equal((await r.task(id)).assigneeId, null, 'the task is not taken');
  const after = await r.leases();
  assert.equal(after.length, 1);
  assert.equal(after[0]?.taskId, null, 'the claim handed over is not moved');
});

test('a start cut off before it changes anything changes nothing', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const restore = cutOff(r, (url) => url.startsWith('/v1/leases'));
  const result = await r.koala(['task', 'start', id]);
  restore();
  assert.equal(result.exit, 3, result.stdout);
  sentenceAndNext(result.stderr);
  assert.equal((await r.task(id)).assigneeId, null);
});
