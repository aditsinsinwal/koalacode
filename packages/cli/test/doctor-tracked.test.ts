/**
 * KC-232. Tests the tracked-file check.
 *
 * Purity: I/O. Reads and writes only sandbox repositories.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkTracked } from '../src/doctor/tracked.ts';
import { sandbox, TOKEN } from './sandbox.ts';

test('doctor detects staged and unstaged tokens from a subdirectory without disclosing them', (t) => {
  const { repo, git, env, remove } = sandbox();
  t.after(remove);
  const cwd = join(repo, 'nested');
  mkdirSync(cwd);
  const file = join(repo, 'unusual\nname');
  writeFileSync(file, TOKEN);
  assert.equal(checkTracked({ cwd, env }).result, 'passed');
  git(['add', '.']);
  writeFileSync(file, 'clean');
  const staged = checkTracked({ cwd, env });
  assert.equal(staged.result, 'failed');
  assert.ok(!JSON.stringify(staged).includes(TOKEN));
  git(['add', '.']);
  assert.equal(checkTracked({ cwd, env }).result, 'passed');
  writeFileSync(file, '\0'.repeat(65530) + TOKEN);
  assert.deepEqual(checkTracked({ cwd, env }), staged);
});

test('doctor never follows links or inspects client sign-in files', (t) => {
  const { repo: cwd, git, root, env, remove } = sandbox();
  t.after(remove);
  const sub = join(cwd, 'dir');
  mkdirSync(sub);
  writeFileSync(join(sub, 'file'), 'clean');
  writeFileSync(join(cwd, 'auth.json'), TOKEN);
  symlinkSync(join(root, 'outside', 'file'), join(cwd, 'link'));
  git(['add', '.']);
  renameSync(sub, join(root, 'outside'));
  writeFileSync(join(root, 'outside', 'file'), TOKEN);
  symlinkSync(join(root, 'outside'), sub);
  const skipped = checkTracked({ cwd, env });
  assert.equal(skipped.result, 'not_run');
  assert.match(skipped.message, /Skipped 3 tracked/);
  assert.match(skipped.message, /sign-in/);
  assert.match(skipped.message, /links/);
  assert.match(skipped.message, /"link"/);
  assert.equal(skipped.exit, undefined);
  assert.equal(checkTracked({ cwd, env: {} }).result, 'not_run');
});

test('committed credential names and client backups count as skipped', (t) => {
  const { repo: cwd, git, env, remove } = sandbox();
  t.after(remove);
  for (const name of ['db-credentials.json', '.claude.json.backup', 'auth.json.old']) {
    writeFileSync(join(cwd, name), TOKEN);
  }
  git(['add', '.']);
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'fixture']);
  const result = checkTracked({ cwd, env });
  assert.equal(result.result, 'not_run');
  assert.match(result.message, /Skipped 3 tracked.*sign-in/);
});

test('git pathspec variables cannot hide an indexed token', (t) => {
  const { repo: cwd, git, env, remove } = sandbox();
  t.after(remove);
  const file = join(cwd, 'a.txt');
  writeFileSync(file, TOKEN);
  git(['add', '.']);
  writeFileSync(file, 'clean');
  for (const flag of [
    'GIT_LITERAL_PATHSPECS',
    'GIT_GLOB_PATHSPECS',
    'GIT_NOGLOB_PATHSPECS',
    'GIT_ICASE_PATHSPECS',
  ]) {
    assert.equal(checkTracked({ cwd, env: { ...env, [flag]: '1' } }).result, 'failed');
  }
});

test('a non-UTF-8 tracked name retains its working copy bytes', {
  skip: process.platform !== 'linux',
}, (t) => {
  const { repo: cwd, git, env, remove } = sandbox();
  t.after(remove);
  const file = Buffer.concat([Buffer.from(`${cwd}/`), Buffer.from([255])]);
  writeFileSync(file, 'clean');
  git(['add', '.']);
  writeFileSync(file, TOKEN);
  assert.equal(checkTracked({ cwd, env }).result, 'failed');
});

test('doctor scans folders with decomposed accents', (t) => {
  const { repo: cwd, git, env, remove } = sandbox();
  t.after(remove);
  const dir = join(cwd, 'cafe\u0301');
  mkdirSync(dir);
  writeFileSync(join(dir, 'file'), 'clean');
  git(['add', '.']);
  assert.equal(checkTracked({ cwd, env }).result, 'passed');
});

for (const conflict of [true, false]) {
  test(
    conflict ? 'doctor counts unmerged paths once' : 'doctor handles file lists over 1 MiB',
    (t) => {
      const { repo: cwd, env, remove } = sandbox();
      t.after(remove);
      const git = (args: string[], input: string) =>
        execFileSync('git', args, { cwd, env, input, encoding: 'utf8' });
      const hash = git(['hash-object', '-w', '--stdin'], conflict ? TOKEN : '').trim();
      const entries = conflict
        ? [2, 3].map((stage) => `100644 ${hash} ${stage}\tconflicted\n`)
        : Array.from({ length: 5000 }, (_, i) => `100644 ${hash}\t${'a'.repeat(220)}${i}\n`);
      git(['update-index', '--index-info'], entries.join(''));
      const result = checkTracked({ cwd, env });
      assert.equal(result.result, 'not_run');
      assert.match(
        result.message,
        conflict ? /Skipped 1 tracked path.*unmerged.*conflicted/ : /Skipped 5000 tracked paths/,
      );
    },
  );
}
