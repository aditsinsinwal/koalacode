/** KC-001. The policy checks read a real repository, links included. I/O in a temporary directory. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { repositoryFiles } from './checks.ts';

test('links are read as their target path and never followed', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'kc-checks-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'repo');
  mkdirSync(join(base, 'outside'));
  mkdirSync(root);
  writeFileSync(join(base, 'outside.txt'), 'outside the repository');
  writeFileSync(join(root, 'file.txt'), 'inside');
  symlinkSync('../outside', join(root, 'folder-link'));
  symlinkSync('../outside.txt', join(root, 'file-link'));
  symlinkSync('../missing', join(root, 'broken-link'));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  execFileSync('git', ['init', '-q', root], { env });

  const files = repositoryFiles(root)?.sort((a, b) => a.path.localeCompare(b.path));
  assert.deepEqual(files, [
    { path: 'broken-link', text: '../missing' },
    { path: 'file-link', text: '../outside.txt' },
    { path: 'file.txt', text: 'inside' },
    { path: 'folder-link', text: '../outside' },
  ]);
});
