/**
 * KC-001. End-to-end proof that the installed guards block: a real `git push` to a local bare
 * repository, and the real Claude Code hook process. I/O in a temporary directory, no network.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const source = join(import.meta.dirname, '..', '..');
let base = '';
let repo = '';

/** Git exports GIT_* to hooks. Drop them so these tests also work when run from inside a hook. */
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
);

function run(command: string, args: string[], options: { cwd?: string; input?: string } = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repo,
    encoding: 'utf8',
    env: { ...env, CLAUDE_PROJECT_DIR: repo },
    ...(options.input === undefined ? {} : { input: options.input }),
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

function git(...args: string[]) {
  const result = run('git', args);
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.output}`);
}

function commit(name: string) {
  writeFileSync(join(repo, name), name);
  git('add', name);
  git('commit', '-qm', name);
}

before(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'kc-hooks-')));
  repo = join(base, 'repo');
  mkdirSync(repo);
  run('git', ['init', '-q', '--bare', join(base, 'remote.git')]);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Sam Example');
  git('config', 'user.email', 'sam@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('remote', 'add', 'origin', join(base, 'remote.git'));
  cpSync(join(source, 'scripts'), join(repo, 'scripts'), { recursive: true });
  writeFileSync(join(repo, 'package.json'), '{"type":"module"}');
  git('add', '.');
  git('commit', '-qm', 'first');
  git('push', '-q', 'origin', 'main'); // guards are not on yet
  const installed = run(join(repo, 'scripts/kc'), ['install-hooks']);
  assert.equal(installed.status, 0, installed.output);
});

after(() => rmSync(base, { recursive: true, force: true }));

test('git push to main is blocked and the remote does not move', () => {
  commit('on-main');
  const result = run('git', ['push', 'origin', 'main']);
  assert.notEqual(result.status, 0);
  assert.match(result.output, /\[pushToMain\]/);
  assert.equal(run('git', ['ls-remote', 'origin', 'main']).output.includes('main'), true);
  const remote = run('git', ['rev-parse', 'origin/main']).output;
  assert.notEqual(remote, run('git', ['rev-parse', 'main']).output);
});

test('a branch push works, and force pushing it is blocked', () => {
  git('switch', '-qc', 'room/KC-001-x');
  commit('one');
  git('push', '-q', 'origin', 'HEAD');
  git('commit', '-q', '--amend', '-m', 'rewritten');
  const result = run('git', ['push', '--force', 'origin', 'HEAD']);
  assert.notEqual(result.status, 0);
  assert.match(result.output, /\[forcePush\]/);
});

test('install-hooks refuses to replace someone else’s hooks path', () => {
  git('config', 'core.hooksPath', 'elsewhere');
  const result = run(join(repo, 'scripts/kc'), ['install-hooks']);
  git('config', 'core.hooksPath', 'scripts/git-hooks');
  assert.notEqual(result.status, 0);
  assert.match(result.output, /already set to elsewhere/);
});

const claudeHook = (input: string) =>
  run(process.execPath, [join(repo, 'scripts/kit/claude-guard.ts')], { input });
const bash = (command: string) =>
  JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: repo });

for (const [code, command] of [
  ['pushToMain', 'git push origin main'],
  ['forcePush', 'git push --force origin room/KC-001-x'],
  ['resetHard', 'git reset --hard'],
  ['removeOutsideWorktree', 'rm -rf ../remote.git'],
] as const) {
  test(`the Claude Code hook blocks: ${command}`, () => {
    const result = claudeHook(bash(command));
    assert.equal(result.status, 2);
    assert.match(result.output, new RegExp(`\\[${code}\\]`));
  });
}

test('the Claude Code hook allows deletes in any worktree of this repository', () => {
  git('worktree', 'add', '-q', join(base, 'other'), '-b', 'room/KC-002-y');
  assert.equal(claudeHook(bash(`rm -rf ${join(base, 'other', 'scripts')}`)).status, 0);
  assert.equal(claudeHook(bash('rm -rf scripts/kit')).status, 0);
});

test('the Claude Code hook blocks when it cannot read its payload', () => {
  for (const input of ['', 'nonsense', '{}', '{"cwd":"/x","tool_input":{}}']) {
    assert.equal(claudeHook(input).status, 2, input);
  }
});
