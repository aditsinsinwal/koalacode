/**
 * KC-240. `koala task start` when a step fails: what it reports, and carrying on. A real loopback
 * room.
 *
 * Purity: I/O. Temporary repositories and a room started in-process, through `task-room.ts`.
 * Reads: synthetic tasks, git state in the sandbox and the room's replies.
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  cutOff,
  lockedFolder,
  type Room,
  room,
  sentenceAndNext,
  started,
  worktreeOf,
} from './task-room.ts';

const AGAIN = 'Run the same command again to carry on, or see `koala status`.';
/** Nothing a stopped start says may undo something, so it names no such command. */
const UNDOING =
  /give-back|give it back|koala release|koala task finish|git worktree remove|git branch -d/;

/** Two lines: what went wrong with what is known, then the one way on. */
function stoppedWith(stderr: string, done: string) {
  sentenceAndNext(stderr);
  const [message = '', next = ''] = stderr.trimEnd().split('\n');
  assert.ok(message.includes(` Done: ${done}`), message);
  assert.equal(next, AGAIN);
  assert.doesNotMatch(stderr, UNDOING);
  return message;
}

/** Makes `git worktree add` fail with what a failing hook prints, after git made the worktree. */
function failingHook(r: Room) {
  const hooks = join(r.box.root, 'hooks');
  mkdirSync(hooks);
  writeFileSync(
    join(hooks, 'post-checkout'),
    "#!/bin/sh\nprintf '\\033[31mhook says no\\033[0m\\nsecond line\\n' >&2\nexit 1\n",
  );
  chmodSync(join(hooks, 'post-checkout'), 0o755);
  assert.ok(r.git(['config', 'core.hooksPath', hooks]).ok);
  return () => assert.ok(r.git(['config', '--unset', 'core.hooksPath']).ok);
}

test('start stops when git cannot make the worktree, undoes nothing, and carries on', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask([]);
  const folder = lockedFolder(r);
  const args = [
    'task',
    'start',
    id,
    '--path',
    'lib/a/**',
    '--path',
    "it's/**",
    '--worktree',
    folder,
  ];
  const result = await r.koala(args);
  assert.equal(result.exit, 1, result.stdout);
  const [lease] = await r.leases();
  assert.ok(lease);
  const branch = `koala/${id}`;
  const branchMade = r.git(['show-ref', '--verify', `refs/heads/${branch}`]).ok;
  const message = stoppedWith(
    result.stderr,
    `this start gave task \`${id}\` to you and set it in progress, on the branch \`${branch}\`; your claim \`${lease.id}\` holds lib/a/**, it's/**; ${
      branchMade
        ? `the branch \`${branch}\` exists, but git made no worktree for it.`
        : 'git made no worktree.'
    }`,
  );
  // What git printed is shown, and nothing is said to be maybe.
  assert.match(message, /^Git could not create a worktree for .* Git said: "fatal: /);
  assert.doesNotMatch(message, /may /);
  const after = await r.task(id);
  assert.equal(after.state, 'in-progress');
  assert.equal(after.assigneeId, r.me);
  assert.equal(after.branch, branch);
  assert.deepEqual(lease.globs, ['lib/a/**', "it's/**"]);

  // The same command carries on, with the same claim.
  chmodSync(dirname(folder), 0o755);
  const again = await r.koala([...args, '--json']);
  assert.equal(again.exit, 0, again.stdout);
  assert.equal((JSON.parse(again.stdout) as { lease: { id: string } }).lease.id, lease.id);
  assert.equal((await r.leases()).length, 1);
  assert.ok(existsSync(folder));
});

test('start changes no claim or task when git fails for a task already yours', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const first = await started(r, id);
  // The worktree goes, the branch stays, and a second start of the same task fails in git.
  assert.ok(r.git(['worktree', 'remove', first.worktree]).ok);
  const before = await r.task(id);
  const result = await r.koala(['task', 'start', id, '--worktree', lockedFolder(r)]);
  assert.equal(result.exit, 1, result.stdout);
  stoppedWith(
    result.stderr,
    `task \`${id}\` was already yours, and this start did not change it; your claim \`${first.lease.id}\` holds src/api/**; git made no worktree.`,
  );
  assert.deepEqual(
    (await r.leases()).map(({ id: lease }) => lease),
    [first.lease.id],
  );
  const after = await r.task(id);
  assert.equal(after.assigneeId, before.assigneeId);
  assert.equal(after.state, before.state);
  assert.equal(after.branch, before.branch);
});

test('start reports a refused claim, leaves the task taken, and carries on', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const theirs = await r.other.call('POST /v1/leases', { body: { globs: ['src/api/**'] } });
  assert.ok(theirs.ok);
  const result = await r.koala(['task', 'start', id]);
  assert.equal(result.exit, 1, result.stderr);
  assert.match(result.stderr, /member-two holds `src\/api\/\*\*`/);
  stoppedWith(
    result.stderr,
    `this start gave task \`${id}\` to you and set it in progress, on the branch \`koala/${id}\`; nothing was claimed; git made no worktree.`,
  );
  const after = await r.task(id);
  assert.equal(after.state, 'in-progress');
  assert.equal(after.assigneeId, r.me);
  assert.ok(!existsSync(worktreeOf(r, id)));
  assert.ok(!r.git(['show-ref', '--verify', `refs/heads/koala/${id}`]).ok);

  // When the other claim ends, the same start carries on.
  assert.ok((await r.other.call('DELETE /v1/leases/{id}', { id: theirs.value.id })).ok);
  assert.ok((await started(r, id)).worktreeCreated);
});

test('start says an answer it lost may have taken the task or made the claim', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const on = `on the branch \`koala/${id}\``;
  let restore = cutOff(r, (_url, method) => method === 'PATCH');
  const task = await r.koala(['task', 'start', id]);
  restore();
  assert.equal(task.exit, 3, task.stdout);
  const lostTask = stoppedWith(task.stderr, 'nothing was claimed; git made no worktree.');
  assert.ok(
    lostTask.endsWith(
      ` As the room's answer was lost, this start may have given task \`${id}\` to you and set it in progress, ${on}.`,
    ),
    lostTask,
  );

  const claims = (url: string, method: string) => method === 'POST' && url.startsWith('/v1/leases');
  restore = cutOff(r, claims);
  const claim = await r.koala(['task', 'start', id]);
  restore();
  assert.equal(claim.exit, 3, claim.stdout);
  const lostClaim = stoppedWith(
    claim.stderr,
    `this start gave task \`${id}\` to you and set it in progress, ${on}; git made no worktree. As the room's answer was lost, src/api/** may have been claimed for you.`,
  );
  assert.ok(lostClaim.endsWith('claimed for you.'), lostClaim);

  // The task is now this member's, and the next try leaves it as it is.
  restore = cutOff(r, claims);
  const again = await r.koala(['task', 'start', id]);
  restore();
  assert.equal(again.exit, 3, again.stdout);
  stoppedWith(
    again.stderr,
    `task \`${id}\` was already yours, and this start did not change it; git made no worktree. As the room's answer was lost, src/api/** may have been claimed for you.`,
  );
  assert.equal((await r.task(id)).assigneeId, r.me);

  const done = await started(r, id);
  assert.ok(done.worktreeCreated);
  assert.equal((await r.leases()).length, 1);
});

test('start changes nothing back when someone else closes or takes the task meanwhile', async (t) => {
  for (const meanwhile of ['done', 'taken'] as const) {
    const r = await room(t);
    const { id } = await r.newTask();
    r.intercept(async (method, path) => {
      if (method === 'POST' && path.startsWith('/v1/leases')) {
        const body =
          meanwhile === 'done'
            ? { state: 'done' as const }
            : { assigneeId: r.otherId, expectedAssigneeId: r.me };
        const patched = await r.other.call('PATCH /v1/tasks/{id}', { id, body });
        assert.ok(patched.ok, JSON.stringify(patched));
      }
      return undefined;
    });
    const result = await r.koala(['task', 'start', id, '--worktree', lockedFolder(r)]);
    r.intercept();
    assert.equal(result.exit, 1, result.stdout);
    stoppedWith(result.stderr, `this start gave task \`${id}\` to you`);
    assert.doesNotMatch(result.stderr, /still yours|is yours|now yours/);
    const after = await r.task(id);
    if (meanwhile === 'done') {
      assert.equal(after.state, 'done');
      assert.equal(after.assigneeId, r.me);
    } else {
      assert.equal(after.assigneeId, r.otherId);
      assert.equal(after.state, 'in-progress');
    }
    assert.equal((await r.leases()).length, 1, 'the claim is kept');
  }
});

test('start names a branch someone else made meanwhile, and leaves it alone', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const branch = `koala/${id}`;
  // A branch with its own commit appears while the task is being taken, so `worktree add -b` fails.
  let other = '';
  r.intercept((method) => {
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
  const [lease] = await r.leases();
  assert.ok(lease);
  const message = stoppedWith(result.stderr, `this start gave task \`${id}\` to you`);
  assert.ok(
    message.endsWith(`; your claim \`${lease.id}\` holds src/api/**; git made no worktree.`),
    message,
  );
  assert.equal(r.git(['rev-parse', branch]).out, other, 'their commit is kept');
  assert.match(message, /Git said: "fatal: a branch named '[^']+' already exists"\./);
});

test('start shows what a failing hook printed, names the worktree, and carries on', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const unhook = failingHook(r);
  const result = await r.koala(['task', 'start', id]);
  assert.equal(result.exit, 1);
  assert.ok(!result.stderr.includes('\u001b'), 'no escape code is printed');
  assert.match(result.stderr, /Git said: "hook says no second line"\./);
  const path = worktreeOf(r, id);
  const branch = `koala/${id}`;
  assert.ok(existsSync(path));
  stoppedWith(result.stderr, '');
  assert.ok(
    result.stderr.includes(`; git lists a worktree for \`${branch}\` at \`${path}\`.`),
    result.stderr,
  );
  assert.equal((await r.leases()).length, 1);
  assert.equal((await r.task(id)).assigneeId, r.me);

  unhook();
  const again = await started(r, id);
  assert.equal(again.worktreeCreated, false);
});

test('start names the folder a hook left off the branch, and never says git made none', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const hooks = join(r.box.root, 'hooks');
  mkdirSync(hooks);
  writeFileSync(
    join(hooks, 'post-checkout'),
    '#!/bin/sh\ngit -c core.hooksPath=/dev/null checkout -q --detach\nexit 1\n',
  );
  chmodSync(join(hooks, 'post-checkout'), 0o755);
  assert.ok(r.git(['config', 'core.hooksPath', hooks]).ok);
  const result = await r.koala(['task', 'start', id]);
  assert.equal(result.exit, 1, result.stdout);
  const path = worktreeOf(r, id);
  assert.ok(existsSync(path));
  const message = stoppedWith(result.stderr, '');
  assert.ok(
    message.endsWith(
      `; the folder \`${path}\` exists, but git lists no worktree on \`koala/${id}\` there.`,
    ),
    message,
  );
  assert.doesNotMatch(message, /git made no worktree/);
});

test('start never says it set in progress a task that already was', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const body = { state: 'in-progress' as const, assigneeId: null, expectedAssigneeId: null };
  const patched = await r.other.call('PATCH /v1/tasks/{id}', { id, body });
  assert.ok(patched.ok, JSON.stringify(patched));
  const folder = lockedFolder(r);
  const result = await r.koala(['task', 'start', id, '--worktree', folder]);
  assert.equal(result.exit, 1, result.stdout);
  const message = stoppedWith(
    result.stderr,
    `this start gave task \`${id}\` to you and set its branch to \`koala/${id}\`;`,
  );
  assert.doesNotMatch(message, /in progress/);
  chmodSync(dirname(folder), 0o755);

  // A task already this member's and in progress, given a new branch.
  const mine = await r.newTask(['lib/**']);
  const take = { state: 'in-progress' as const, assigneeId: r.me, expectedAssigneeId: null };
  assert.ok((await r.other.call('PATCH /v1/tasks/{id}', { id: mine.id, body: take })).ok);
  const blocked = lockedFolder(r, 'second');
  const again = await r.koala(['task', 'start', mine.id, '--worktree', blocked]);
  assert.equal(again.exit, 1, again.stdout);
  const said = stoppedWith(
    again.stderr,
    `task \`${mine.id}\` was already yours, and this start set its branch to \`koala/${mine.id}\`;`,
  );
  assert.doesNotMatch(said, /in progress/);
});

test('the same start carries on through a folder named by a symbolic link', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const real = join(r.box.root, 'trees');
  mkdirSync(real);
  const link = join(r.box.root, 'linked');
  symlinkSync(real, link);
  const args = ['task', 'start', id, '--worktree', join(link, 'tree')];
  const unhook = failingHook(r);
  const failed = await r.koala(args);
  assert.equal(failed.exit, 1, failed.stdout);
  assert.ok(existsSync(join(real, 'tree')));
  unhook();
  const again = await r.koala([...args, '--json']);
  assert.equal(again.exit, 0, again.stderr || again.stdout);
  assert.equal((JSON.parse(again.stdout) as { worktreeCreated: boolean }).worktreeCreated, false);
});

test('of two starts of a task already yours, the one git refuses claims nothing as its own', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const first = await started(r, id);
  assert.ok(r.git(['worktree', 'remove', first.worktree]).ok);
  // Both decide to make the worktree before either claims.
  let claims = 0;
  let release: () => void = () => {};
  const bothPlaced = new Promise<void>((done) => {
    release = done;
  });
  r.intercept(async (method, path) => {
    if (method === 'POST' && path.startsWith('/v1/leases')) {
      if (++claims === 2) release();
      await bothPlaced;
    }
    return undefined;
  });
  const results = await Promise.all([
    r.koala(['task', 'start', id]),
    r.koala(['task', 'start', id]),
  ]);
  r.intercept();
  assert.deepEqual(results.map(({ exit }) => exit).sort(), [0, 1], JSON.stringify(results));
  const loser = results.find(({ exit }) => exit === 1)?.stderr ?? '';
  // The claim is the one both share, so it is named as held, never as this start's to release.
  stoppedWith(
    loser,
    `task \`${id}\` was already yours, and this start did not change it; your claim \`${first.lease.id}\` holds src/api/**; `,
  );
  assert.doesNotMatch(loser, /this start claimed|git made the worktree/);
  assert.deepEqual(
    (await r.leases()).map(({ id: lease }) => lease),
    [first.lease.id],
  );
  assert.ok(existsSync(first.worktree));
  assert.equal((await r.task(id)).assigneeId, r.me);
});
