/**
 * KC-220. Classification of tool calls, and how paths are placed inside or outside the repository.
 *
 * Purity: I/O. Makes links in the system temp folder.
 * Reads: only what it makes.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { destructiveIn } from '@koalacode/adapter-shared';
import { cpuMs, setup } from './support.ts';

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
    ['git branch -fD old', 'history-rewrite'],
    ['git -C "my dir" push --force', 'force-push'],
    ["git -C 'my dir' reset --hard", 'history-rewrite'],
    ['git -C my\\ dir rebase main', 'history-rewrite'],
    ['git -c user.name="A B" push -f', 'force-push'],
    ['git --git-dir="my dir/.git" reset --hard', 'history-rewrite'],
    ['echo "$(git -C "my dir" push --force)"', 'force-push'],
    ['bash -c "git -C \'my dir\' push --force"', 'force-push'],
    ['echo ) ; git -C "my dir" rebase main', 'history-rewrite'],
    ['git -C "my dir" push --force', 'force-push', 'PowerShell'],
    ['git -C $(git rev-parse --show-toplevel) reset --hard', 'history-rewrite'],
    ['git -C `pwd` reset --hard', 'history-rewrite'],
    ['git -C `echo a b` reset --hard', 'history-rewrite'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    ['git -C ${DIR} reset --hard', 'history-rewrite'],
    ['git push origin $(git branch --show-current) --force', 'force-push'],
    ['git push origin `git branch --show-current` --force', 'force-push'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    ['git push origin ${BRANCH:-a b} --force', 'force-push'],
    ['git -C $(pwd)/sub push -f', 'force-push'],
    ['git -C $(pwd) push origin main', null],
    ['git -C "my dir" push origin main', null],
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

test('rm names a file as the disk spells it', async (t) => {
  const s = await setup(t);
  writeFileSync(join(s.repo, 'package-lock.json'), '{}');
  writeFileSync(join(s.repo, 'src', 'a.ts'), '');
  // On a case-sensitive disk the other spelling is another file, and is reported as written.
  const folds = existsSync(join(s.repo, 'PACKAGE-LOCK.JSON'));
  await s.run('PreToolUse/bash', { tool_input: { command: 'rm PACKAGE-LOCK.JSON SRC/A.TS' } });
  assert.deepEqual(
    s.bodies('POST /v1/decide')[0].paths,
    folds ? ['package-lock.json', 'src/a.ts'] : ['PACKAGE-LOCK.JSON', 'SRC/A.TS'],
  );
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

test('a command too long to read in time needs approval', async (t) => {
  const s = await setup(t);
  const long = (length: number) => `echo ${'a'.repeat(length - 5)}`;
  const deep = `echo ${'$('.repeat(4_990)}`;
  for (const command of [long(10_000), long(10_001), deep]) {
    await s.run('PreToolUse/bash', { tool_input: { command } });
  }
  assert.deepEqual(
    s.bodies('POST /v1/decide').map((body) => body.destructive),
    [null, 'delete-files', 'delete-files'],
  );
  // Each delete word once read every word after it: some 200 ms of work, against 10.
  const repeated = 'rm '.repeat(3_333);
  assert.ok(cpuMs(() => destructiveIn(repeated, false)) < 80);
});

test('a built flag word cannot make reading a command slow', () => {
  // The old patterns took over 100 ms on one such word, and seconds when many commands read it.
  for (const letter of ['r', 'R']) {
    const line = `rm -${letter.repeat(9_900)}!`;
    assert.ok(cpuMs(() => destructiveIn(line, false)) < 50, `rm -${letter}`);
  }
  for (const command of ['git push ', 'git branch ', 'git clean ']) {
    for (const letter of ['f', 'd', 'D', 'M']) {
      const line = `${command.repeat(500)}-${letter.repeat(4_000)}!`.slice(0, 10_000);
      assert.ok(cpuMs(() => destructiveIn(line, false)) < 500, `${command}-${letter}`);
    }
  }
});
