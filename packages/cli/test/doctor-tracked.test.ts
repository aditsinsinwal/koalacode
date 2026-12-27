/**
 * KC-232. Tests the tracked-file check.
 *
 * Purity: I/O. Reads and writes only sandbox repositories.
 */
import assert from 'node:assert/strict';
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
  assert.equal(checkTracked({ cwd, env }).result, 'passed');
  assert.equal(checkTracked({ cwd, env: {} }).result, 'not_run');
});
