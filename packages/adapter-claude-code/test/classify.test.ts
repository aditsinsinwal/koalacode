/**
 * KC-220. Classification of tool calls, and how paths are placed inside or outside the repository.
 *
 * Purity: I/O. Makes links in the system temp folder.
 * Reads: only what it makes.
 */
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setup } from './support.ts';

test('destructive commands are recognised', async (t) => {
  const s = await setup(t);
  for (const [command, expected, tool = 'Bash'] of [
    ['rm a.txt', 'delete-files'],
    ['rm -rf build', 'recursive-delete'],
    ['sudo /bin/rm -fr build', 'recursive-delete'],
    ['ls && rm --recursive x', 'recursive-delete'],
    ['bash -c "rm -rf x"', 'recursive-delete'],
    ["r''m -r x", 'recursive-delete'],
    ['find . -name x -delete', 'recursive-delete'],
    ['find . | xargs rm', 'delete-files'],
    ['echo $(rm x)', 'delete-files'],
    ['git clean -fdx', 'recursive-delete'],
    ['git push --force', 'force-push'],
    ['git -C sub push -uf origin main', 'force-push'],
    ['git push origin +main', 'force-push'],
    ['git push origin :old', 'force-push'],
    ['git push --force-with-lease', 'force-push'],
    ['git reset --hard HEAD~1', 'history-rewrite'],
    ['git rebase main', 'history-rewrite'],
    ['git commit --amend', 'history-rewrite'],
    ['git branch -D old', 'history-rewrite'],
    ['Remove-Item -Recurse -Force build', 'recursive-delete', 'PowerShell'],
    ['del a.txt', 'delete-files', 'PowerShell'],
    ['rm -rf build', 'recursive-delete', 'Monitor'],
    ['git push origin main', null],
    ['git commit -m "tidy rm handling"', null],
    ['npm test', null],
    ['docker run --rm image', null],
  ] as const) {
    s.stub.seen.length = 0;
    await s.run('PreToolUse/bash', { tool_name: tool, tool_input: { command } });
    assert.equal(s.bodies('POST /v1/decide')[0].destructive, expected, command);
  }
});

test('a command names paths only when it is one plain rm', async (t) => {
  const s = await setup(t);
  for (const [command, action, paths, outsideRepo] of [
    ['rm -f src/a.ts notes.txt', 'write', ['src/a.ts', 'notes.txt'], false],
    ['rm ../elsewhere', 'write', [], true],
    ['rm -rf .', 'execute', null, false],
    ['rm *.ts', 'execute', null, false],
    ['rm $FILE', 'execute', null, false],
    ['cd src && rm a.ts', 'execute', null, false],
  ] as const) {
    s.stub.seen.length = 0;
    await s.run('PreToolUse/bash', { tool_input: { command } });
    const [body] = s.bodies('POST /v1/decide');
    assert.deepEqual(
      [body.action, body.paths, body.outsideRepo],
      [action, paths, outsideRepo],
      command,
    );
  }
});

test('links and .. cannot move a path into or out of the repository', async (t) => {
  const s = await setup(t);
  const outside = join(s.base, 'outside');
  mkdirSync(join(outside, 'deep'), { recursive: true });
  symlinkSync(outside, join(s.repo, 'link-out'));
  symlinkSync(join(outside, 'deep'), join(s.repo, 'link-deep'));
  symlinkSync(join(s.repo, 'src'), join(outside, 'link-in'));
  symlinkSync(join(outside, 'missing'), join(s.repo, 'dangling'));
  for (const [path, paths] of [
    [`${s.repo}/link-out/a`, []],
    [`${s.repo}/link-deep/../a`, []],
    [`${s.repo}/dangling`, []],
    [`${s.repo}/../outside/a`, []],
    [`${outside}/link-in/a`, ['src/a']],
    [`${s.repo}/new/../src/a`, ['src/a']],
    ['src/a', ['src/a']],
  ] as const) {
    s.stub.seen.length = 0;
    await s.run('PreToolUse/write', { tool_input: { file_path: path, content: '' } });
    const [body] = s.bodies('POST /v1/decide');
    assert.deepEqual(body.paths, paths, path);
    assert.equal(body.outsideRepo, paths.length === 0, path);
  }
  // The repository is found from a folder inside it.
  s.stub.seen.length = 0;
  await s.run('PreToolUse/bash', { cwd: join(s.repo, 'src'), tool_input: { command: 'rm a' } });
  assert.deepEqual(s.bodies('POST /v1/decide')[0].paths, ['src/a']);
});

test('extra fields are accepted, and unknown tools run with no paths', async (t) => {
  const s = await setup(t);
  const tool_input = { notebook_path: `${s.repo}/a.ipynb`, new_source: 'x', surprise: 1 };
  await s.run('PreToolUse/notebook-edit', { tool_input, extra: true });
  await s.run('PreToolUse/read', { tool_name: 'BrandNewTool' });
  await s.run('PreToolUse/glob', { tool_input: { pattern: '../**' } });
  const [notebook, unknown, glob] = s.bodies('POST /v1/decide');
  assert.deepEqual(notebook.paths, ['a.ipynb']);
  assert.deepEqual([unknown.action, unknown.paths], ['execute', null]);
  assert.equal(glob.outsideRepo, true);
});
