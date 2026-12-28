/**
 * KC-240. `koala task start` with a worktree git still lists, but whose folder is gone. A real
 * loopback room.
 *
 * Purity: I/O. Temporary repositories and a room started in-process, through `task-room.ts`.
 * Reads: synthetic tasks, git state in the sandbox and the room's replies.
 */
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { room, sentenceAndNext, started, worktreeOf } from './task-room.ts';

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
  assert.ok(
    moved.stderr.includes(`worktree at \`${path}\`, but its folder is gone or`),
    moved.stderr,
  );
  sentenceAndNext(moved.stderr);
  assert.ok(!existsSync(another));

  assert.ok(r.git(['worktree', 'prune']).ok);
  const again = await started(r, id);
  assert.ok(again.worktreeCreated);
  assert.equal(again.branchCreated, false);
  assert.ok(existsSync(path));
});

test('start refuses a worktree whose folder lost its .git', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  rmSync(join(path, '.git'));
  const broken = await r.koala(['task', 'start', id]);
  assert.equal(broken.exit, 1, broken.stdout);
  assert.match(broken.stderr, /is no longer a worktree[\s\S]*git worktree prune/);
  sentenceAndNext(broken.stderr);
  assert.doesNotMatch(broken.stdout, /already there/);

  // Locked, git does not call it prunable, and the missing .git is found all the same.
  assert.ok(r.git(['worktree', 'lock', path]).ok);
  const locked = await r.koala(['task', 'start', id]);
  assert.equal(locked.exit, 1, locked.stdout);
  assert.match(locked.stderr, /is no longer a worktree/);
  assert.ok(locked.stderr.includes(`git worktree unlock '${path}'`), locked.stderr);
  sentenceAndNext(locked.stderr);
  assert.doesNotMatch(locked.stdout, /already there/);
});

test('start refuses a locked worktree whose folder was deleted, and names unlock', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  assert.ok(r.git(['worktree', 'lock', path]).ok);
  rmSync(path, { recursive: true, force: true });
  const gone = await r.koala(['task', 'start', id]);
  assert.equal(gone.exit, 1, gone.stdout);
  assert.ok(gone.stderr.includes(`git worktree unlock '${path}'`), gone.stderr);
  sentenceAndNext(gone.stderr);
  assert.doesNotMatch(gone.stdout, /already there/);
  assert.ok(r.git(['worktree', 'unlock', path]).ok);
  assert.ok(r.git(['worktree', 'prune']).ok);
  assert.ok((await started(r, id)).worktreeCreated);
});

test('start refuses a target folder git still lists for a deleted worktree', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = worktreeOf(r, id);
  assert.ok(r.git(['worktree', 'add', '--quiet', '-b', 'elsewhere', path, 'HEAD']).ok);
  rmSync(path, { recursive: true, force: true });
  const gone = await r.koala(['task', 'start', id]);
  assert.equal(gone.exit, 1, gone.stdout);
  assert.ok(
    gone.stderr.includes(`worktree at \`${path}\`, but its folder is gone or`),
    gone.stderr,
  );
  sentenceAndNext(gone.stderr);
  assert.deepEqual(await r.leases(), []);
  assert.equal((await r.task(id)).assigneeId, null);
});

test('start refuses a worktree whose record git points elsewhere', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  // Git keeps, for each worktree, where its .git is. Pointed elsewhere, git calls it prunable
  // and lists it there, where there is no .git.
  const admin = r.git(['rev-parse', '--path-format=absolute', '--git-dir'], path).out;
  writeFileSync(join(admin, 'gitdir'), `${join(r.box.root, 'nowhere', '.git')}\n`);
  assert.ok(existsSync(join(path, '.git')));
  const result = await r.koala(['task', 'start', id]);
  assert.equal(result.exit, 1, result.stdout);
  assert.match(result.stderr, /is no longer a worktree/);
  sentenceAndNext(result.stderr);
});
