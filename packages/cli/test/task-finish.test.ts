/**
 * KC-240. `koala task finish`: storing the handoff and releasing the claims. A real loopback room.
 *
 * Purity: I/O. Temporary repositories and a room started in-process, through `task-room.ts`.
 * Reads: synthetic tasks, git state in the sandbox and the room's replies.
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { parseDraft } from '../src/task.ts';
import { commit, cutOff, refs, room, sentenceAndNext, started, withRemote } from './task-room.ts';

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
  assert.doesNotMatch(result.stdout, /already ended/, "the other member's claim is never tried");
  const left = await r.leases();
  assert.deepEqual(
    left.map(({ globs }) => globs),
    [['docs/**']],
    "only the other member's own claim is left",
  );
});

test('finish says which claims the room kept, and which only may be released', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  const next = `Run \`koala task finish --release-only ${id}\` to carry on, or see \`koala status\`.`;

  r.intercept((method) =>
    method === 'DELETE'
      ? { status: 403, body: JSON.stringify({ error: { code: 'roleDenied', params: {} } }) }
      : undefined,
  );
  const refused = await r.koala(['task', 'finish', '--release-only'], { cwd: path });
  r.intercept();
  assert.equal(refused.exit, 1, refused.stdout);
  sentenceAndNext(refused.stderr);
  assert.match(
    refused.stderr,
    /refused to release 1 of your claims for task .*, so they may still be held\./,
  );
  assert.ok(refused.stderr.endsWith(`${next}\n`), refused.stderr);
  assert.equal((await r.leases()).length, 1);

  // The release reaches the room, and only its answer is lost.
  r.intercept((method) => (method === 'DELETE' ? () => '' : undefined));
  const lost = await r.koala(['task', 'finish', '--release-only'], { cwd: path });
  r.intercept();
  assert.equal(lost.exit, 3, lost.stdout);
  sentenceAndNext(lost.stderr);
  assert.match(
    lost.stderr,
    /answer was lost for 1 of your claims .*, so they may or may not be released\./,
  );
  assert.doesNotMatch(lost.stderr, /still held/);
  assert.deepEqual(await r.leases(), []);
});

test('finish names a claim that ended since it was read, and never says it is held', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const { worktree: path, lease } = await started(r, id);
  let ended = false;
  r.intercept(async (method) => {
    if (method === 'DELETE' && !ended) {
      ended = true;
      assert.ok((await r.client.call('DELETE /v1/leases/{id}', { id: lease.id })).ok);
    }
    return undefined;
  });
  const result = await r.koala(['task', 'finish', '--release-only'], { cwd: path });
  r.intercept();
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stdout, /^Released: nothing$/m);
  assert.match(
    result.stdout,
    /^1 of your claims for it had already ended, or were no longer yours\.$/m,
  );
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /held/);
});

test('finish says a handoff whose answer was lost may be stored, and finds it again', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  const args = ['task', 'finish', '--done', 'Half.', '--remaining', '', '--questions', '', '--yes'];

  // Stored, with its answer lost.
  r.intercept((method, url) =>
    method === 'POST' && url.startsWith('/v1/handoffs') ? () => '' : undefined,
  );
  const lost = await r.koala(args, { cwd: path });
  r.intercept();
  assert.equal(lost.exit, 3, lost.stdout);
  sentenceAndNext(lost.stderr);
  assert.match(lost.stderr, /may or may not be stored\. No claim was released\./);
  assert.match(
    lost.stderr,
    /^Ask the recipient whether it arrived, then run the same command again/m,
  );
  assert.equal((await r.handoffs()).length, 1);
  assert.equal((await r.leases()).length, 1);

  const again = await r.koala([...args, '--json'], { cwd: path });
  assert.equal(again.exit, 0, again.stdout);
  const [handoff] = await r.handoffs();
  assert.equal((await r.handoffs()).length, 1, 'it was not stored twice');
  assert.equal((JSON.parse(again.stdout) as { handoff: { id: string } }).handoff.id, handoff?.id);
  assert.deepEqual(await r.leases(), []);

  // Never sent: the same command stores it.
  const other = await r.newTask(['lib/**']);
  const otherPath = (await started(r, other.id)).worktree;
  const restore = cutOff(r, (url, method) => method === 'POST' && url.startsWith('/v1/handoffs'));
  const dropped = await r.koala(args, { cwd: otherPath });
  restore();
  assert.equal(dropped.exit, 3, dropped.stdout);
  assert.equal((await r.handoffs()).length, 1);
  assert.equal((await r.koala(args, { cwd: otherPath })).exit, 0);
  assert.equal((await r.handoffs()).length, 2);
});

test('finish takes an earlier handoff as its own only when every part is the same', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  const finish = async (...more: string[]) => {
    const args = ['task', 'finish', '--done', 'Half.', '--remaining', '', '--questions', ''];
    const result = await r.koala([...args, ...more, '--yes'], { cwd: path });
    assert.equal(result.exit, 0, result.stderr);
    return (await r.handoffs()).length;
  };
  assert.equal(await finish(), 1);
  assert.equal(await finish(), 1, 'the same handoff is found');
  assert.equal(await finish('--questions', 'Which inputs?'), 2, 'other open questions');
  assert.equal(await finish('--to', 'member-two'), 3, 'another recipient');
  commit(r, path, 'More work');
  assert.equal(await finish(), 4, 'another commit');

  // The other member's handoff to this one, with the same parts, is not this member's.
  const same = {
    to: { memberId: r.me, client: null },
    draftedBy: 'member' as const,
    confirmedByMember: true as const,
    done: 'All.',
    remaining: '',
    openQuestions: '',
    taskId: id,
    branch: `koala/${id}`,
    commit: r.git(['rev-parse', 'HEAD'], path).out,
    worktree: basename(path),
  };
  assert.ok((await r.other.call('POST /v1/handoffs', { body: same })).ok);
  assert.equal((await r.handoffs()).length, 5);
  const mine = await r.koala(
    ['task', 'finish', '--done', 'All.', '--remaining', '', '--questions', '', '--yes'],
    { cwd: path },
  );
  assert.equal(mine.exit, 0, mine.stderr);
  assert.equal((await r.handoffs()).length, 6, 'another author');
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

test('finish releases a live claim of the member whatever its reservedFor says', async (t) => {
  const r = await room(t);
  const { id } = await r.newTask();
  const path = (await started(r, id)).worktree;
  // Only a pending claim is kept for `reservedFor`. A live one is its maker's, whatever the field says.
  r.intercept((method, path_) =>
    method === 'GET' && path_.startsWith('/v1/leases')
      ? (body) => {
          const parsed = JSON.parse(body) as { items: Record<string, unknown>[] };
          for (const item of parsed.items)
            Object.assign(item, { state: 'live', reservedFor: r.otherId });
          return JSON.stringify(parsed);
        }
      : undefined,
  );
  const result = await r.koala(['task', 'finish', '--release-only'], { cwd: path });
  r.intercept();
  assert.equal(result.exit, 0, result.stderr);
  assert.deepEqual(await r.leases(), []);
});
