/**
 * KC-291. `koala connect claude-code` and the matching `koala doctor` check, against a fake
 * `claude` that only logs its argv and keeps its marketplaces and plugins in a file.
 *
 * Purity: I/O. A temporary HOME and the fake. No network and no real Claude Code.
 * Reads: this checkout's plugin files, and the sandbox's own files.
 */
import assert from 'node:assert/strict';
import { cpSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { type Io, run } from '../src/cli.ts';
import { parseVersion, shown } from '../src/connect.ts';
import { checkPlugin } from '../src/doctor/plugin.ts';
import { EXIT } from '../src/errors.ts';
import { createPrompt } from '../src/prompt.ts';
import { fakeClaude } from './fake-claude.ts';
import { type Sandbox, sandbox } from './sandbox.ts';

const ADAPTER = realpathSync(join(import.meta.dirname, '..', '..', 'adapter-claude-code'));
const PLUGIN = join(ADAPTER, 'plugin');
const VERSION = ['--version'];
const MARKETPLACES = ['plugin', 'marketplace', 'list', '--json'];
const PLUGINS = ['plugin', 'list', '--json'];
const ADD = ['plugin', 'marketplace', 'add', ADAPTER, '--scope', 'user', '--json'];
const INSTALL = ['plugin', 'install', 'koala@koalacode', '--scope', 'user', '--json'];
const HERE = {
  id: 'koala@koalacode',
  version: '0.1.0',
  scope: 'user',
  enabled: true,
  installPath: '/cache/koalacode/koala/0.1.0',
  readFromFolder: PLUGIN,
};
const MARKET = { name: 'koalacode', source: 'directory', path: ADAPTER };

let box: Sandbox;
let asked: string[];
beforeEach(() => {
  box = sandbox();
  asked = [];
});
afterEach(() => box.remove());

async function koala(argv: string[], more: Partial<Io> = {}) {
  let stdout = '';
  let stderr = '';
  const exit = await run(argv, {
    env: box.env,
    cwd: box.repo,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    ask: null,
    ...more,
  });
  return { exit, stdout, stderr, all: `${stdout}${stderr}${asked.join('')}` };
}

const answering = (reply: string) => async (question: string) => {
  asked.push(question);
  return reply;
};

describe('koala connect claude-code', () => {
  test('--dry-run prints the exact commands and runs none of them', async () => {
    const claude = fakeClaude(box);
    const text = await koala(['connect', 'claude-code', '--dry-run']);
    assert.equal(text.exit, 0, text.stderr);
    for (const args of [VERSION, MARKETPLACES, PLUGINS, ADD, INSTALL]) {
      assert.ok(text.stdout.includes(shown(args)), shown(args));
    }
    assert.match(text.stdout, /nothing was run/);
    assert.match(text.stdout, /claude plugin uninstall koala@koalacode --scope user/);
    const json = await koala(['connect', 'claude-code', '--dry-run', '--json']);
    const value = JSON.parse(json.stdout) as { commands: string[][]; program: string };
    assert.deepEqual(
      value.commands,
      [VERSION, MARKETPLACES, PLUGINS, ADD, INSTALL].map((args) => ['claude', ...args]),
    );
    assert.equal(value.program, claude.program);
    assert.deepEqual(claude.calls(), []);
    assert.deepEqual(claude.state().plugins, []);
  });

  test('--dry-run without Claude Code still prints the commands', async () => {
    const result = await koala(['connect', 'claude-code', '--dry-run']);
    assert.equal(result.exit, 0);
    assert.match(result.stdout, /not found on PATH/);
    assert.ok(result.stdout.includes(shown(INSTALL)));
  });

  test('connects with an argument list, and a second run changes nothing', async () => {
    const claude = fakeClaude(box);
    const first = await koala(['connect', 'claude-code', '--yes']);
    assert.equal(first.exit, 0, first.all);
    assert.deepEqual(claude.calls(), [VERSION, MARKETPLACES, PLUGINS, ADD, INSTALL, PLUGINS]);
    assert.match(first.stdout, /Claude Code is connected to koalacode\./);
    assert.ok(first.stdout.includes(PLUGIN));
    assert.match(first.stdout, /\/reload-plugins/);
    assert.match(first.stdout, /To undo it, run `claude plugin uninstall koala@koalacode/);

    claude.clearCalls();
    const again = await koala(['connect', 'claude-code', '--json']);
    assert.equal(again.exit, 0, again.all);
    assert.deepEqual(claude.calls(), [VERSION, MARKETPLACES, PLUGINS]);
    const value = JSON.parse(again.stdout) as { connected: boolean; changed: boolean };
    assert.deepEqual([value.connected, value.changed], [true, false]);
    assert.equal(claude.state().plugins.length, 1);
  });

  test('installs only what is missing', async () => {
    const claude = fakeClaude(box, { marketplaces: [MARKET] });
    const result = await koala(['connect', 'claude-code', '--yes']);
    assert.equal(result.exit, 0, result.all);
    assert.deepEqual(claude.calls(), [VERSION, MARKETPLACES, PLUGINS, INSTALL, PLUGINS]);
  });

  test('asks first, and changes nothing when the answer is no or missing', async () => {
    const claude = fakeClaude(box);
    const declined = await koala(['connect', 'claude-code'], { ask: answering('n') });
    assert.equal(declined.exit, 0);
    assert.match(
      asked[0] ?? '',
      /claude plugin marketplace add[\s\S]*Connect Claude Code\? \[y\/N\]/,
    );
    assert.match(declined.stdout, /Nothing was changed/);
    const silent = await koala(['connect', 'claude-code']);
    assert.equal(silent.exit, EXIT.usage);
    assert.match(silent.stderr, /--yes/);
    assert.ok(!claude.calls().some((args) => args.includes('add') || args.includes('install')));

    const agreed = await koala(['connect', 'claude-code'], { ask: answering('y') });
    assert.equal(agreed.exit, 0, agreed.all);
    assert.equal(claude.state().plugins.length, 1);
  });

  test('says plainly when Claude Code is missing or too old', async () => {
    const missing = await koala(['connect', 'claude-code', '--yes']);
    assert.equal(missing.exit, EXIT.notSetUp);
    assert.match(missing.stderr, /Claude Code was not found on PATH\./);

    const claude = fakeClaude(box, { version: '2.1.294 (Claude Code)' });
    const old = await koala(['connect', 'claude-code', '--yes']);
    assert.equal(old.exit, EXIT.notSetUp);
    assert.match(old.stderr, /Claude Code 2\.1\.294 is too old for koalacode, .*2\.1\.295/);
    assert.deepEqual(claude.calls(), [VERSION]);

    claude.clearCalls();
    claude.set({ version: 'not a version' });
    const unreadable = await koala(['connect', 'claude-code', '--yes']);
    assert.equal(unreadable.exit, EXIT.notSetUp);
    assert.deepEqual(claude.calls(), [VERSION]);
  });

  test('a failing command is named, with what Claude Code said and how to undo', async () => {
    const message = JSON.stringify({ command: 'install', outcome: 'failed', message: 'Disk full' });
    const claude = fakeClaude(box, { fail: { install: { status: 1, stdout: `${message}\n` } } });
    const result = await koala(['connect', 'claude-code', '--yes']);
    assert.equal(result.exit, EXIT.refused);
    assert.ok(result.stderr.includes(`\`${shown(INSTALL)}\` failed: Disk full`), result.stderr);
    assert.ok(result.stderr.includes(`It ran \`${shown(ADD)}\` first.`), result.stderr);
    assert.match(result.stderr, /claude plugin marketplace remove koalacode/);
    assert.deepEqual(claude.calls(), [VERSION, MARKETPLACES, PLUGINS, ADD, INSTALL]);

    claude.set({ fail: { 'marketplace list': { status: 1, stderr: 'broken\n' } } });
    const list = await koala(['connect', 'claude-code', '--yes']);
    assert.equal(list.exit, EXIT.notSetUp);
    assert.match(list.stderr, /claude plugin marketplace list --json` failed: broken/);
  });

  test('a marketplace of the same name from elsewhere is left alone', async () => {
    const other = { name: 'koalacode', source: 'directory', path: box.root };
    const claude = fakeClaude(box, { marketplaces: [other] });
    const result = await koala(['connect', 'claude-code', '--yes']);
    assert.equal(result.exit, EXIT.notSetUp);
    assert.match(result.stderr, /already has a marketplace named koalacode/);
    assert.ok(result.stderr.includes(box.root));
    assert.deepEqual(claude.calls(), [VERSION, MARKETPLACES]);
  });

  test('an installed plugin that is turned off is reported, not changed', async () => {
    const claude = fakeClaude(box, {
      marketplaces: [MARKET],
      plugins: [{ ...HERE, enabled: false }],
    });
    const result = await koala(['connect', 'claude-code', '--yes']);
    assert.equal(result.exit, EXIT.notSetUp);
    assert.match(result.stdout, /turned off/);
    assert.match(result.stdout, /claude plugin enable koala@koalacode/);
    assert.deepEqual(claude.calls(), [VERSION, MARKETPLACES, PLUGINS]);
  });

  test('is refused in an agent session, and needs a client it knows', async () => {
    const claude = fakeClaude(box);
    const agent = await koala(['connect', 'claude-code', '--yes'], {
      env: { ...box.env, CLAUDE_CODE_SESSION_ID: 's_1' },
    });
    assert.equal(agent.exit, EXIT.refused);
    assert.match(agent.stderr, /Only a person/);
    for (const argv of [['connect'], ['connect', 'codex'], ['connect', 'cursor']]) {
      const result = await koala(argv);
      assert.equal(result.exit, EXIT.usage, argv.join(' '));
    }
    assert.deepEqual(claude.calls(), []);
  });

  test('reads versions and shows commands as typed', () => {
    assert.deepEqual(parseVersion('2.1.358 (Claude Code)\n'), [2, 1, 358]);
    assert.equal(parseVersion('v22.18.0'), undefined);
    assert.equal(parseVersion('2.1'), undefined);
    assert.equal(shown(['plugin', 'add', "/a b/it's"]), "claude plugin add '/a b/it'\\''s'");
  });
});

describe('koala doctor: the Claude Code plugin', () => {
  const doctor = () =>
    checkPlugin({
      env: box.env,
      cwd: box.repo,
      session: null,
      args: [],
      flags: {},
      prompt: createPrompt({}, null),
    });

  test('is not applicable without Claude Code', () => {
    assert.deepEqual(
      doctor().map((c) => c.result),
      ['not_applicable'],
    );
  });

  test('passes when the plugin loads in place from this checkout', () => {
    fakeClaude(box, { marketplaces: [MARKET], plugins: [HERE] });
    const [check] = doctor();
    assert.equal(check?.result, 'passed', check?.message);
    assert.ok(check?.message.includes(PLUGIN));
  });

  test('fails with the next step when it is missing, off, too old or elsewhere', () => {
    const claude = fakeClaude(box);
    const first = () => doctor()[0];
    assert.equal(first()?.result, 'failed');
    assert.equal(first()?.exit, EXIT.notSetUp);
    assert.match(first()?.next ?? '', /koala connect claude-code/);

    claude.set({ plugins: [{ ...HERE, enabled: false }] });
    assert.match(first()?.message ?? '', /turned off/);

    claude.set({ plugins: [{ ...HERE, readFromFolder: box.root }] });
    assert.match(first()?.message ?? '', /another folder/);

    claude.set({ plugins: [HERE], version: '2.0.0 (Claude Code)' });
    assert.match(first()?.message ?? '', /too old/);

    claude.set({ version: 'v22.18.0' });
    assert.equal(first()?.result, 'not_run');
    claude.set({ version: '2.1.358', fail: { list: { status: 1 } } });
    assert.equal(first()?.result, 'not_run');
  });

  test('warns when Claude Code loads a copy, and says when the copy is older', () => {
    const copy = join(box.root, 'cache', 'koala');
    cpSync(PLUGIN, copy, { recursive: true });
    const entry = { ...HERE, installPath: copy, readFromFolder: undefined };
    const claude = fakeClaude(box, { plugins: [entry] });
    const current = doctor()[0];
    assert.equal(current?.result, 'failed');
    assert.match(current?.message ?? '', /does not follow this checkout/);
    writeFileSync(join(copy, 'hooks', 'koala-hook.mjs'), '// an older hook\n');
    const stale = doctor()[0];
    assert.equal(stale?.result, 'failed');
    assert.match(stale?.message ?? '', /probably older/);
    assert.match(stale?.next ?? '', /claude plugin marketplace remove koalacode/);
    assert.deepEqual(
      claude.calls().filter((args) => args[0] === 'plugin'),
      [PLUGINS, PLUGINS],
    );
  });

  test('passes only for a user-scope install, and names a project or local one', () => {
    const claude = fakeClaude(box, { marketplaces: [MARKET] });
    const other = join(box.root, 'other-project');
    const project = { ...HERE, scope: 'project', projectPath: box.repo };
    const local = { ...HERE, scope: 'local', projectPath: box.repo };
    for (const [plugins, where] of [
      [[project], `project scope in ${box.repo}`],
      [[local], `local scope in ${box.repo}`],
      [[{ ...project, projectPath: other }], `project scope in ${other}`],
      [[{ ...HERE, scope: 'project' }], 'project scope.'],
    ] as const) {
      claude.set({ plugins: [...plugins] });
      const check = doctor()[0];
      assert.equal(check?.result, 'failed', where);
      assert.equal(check?.exit, EXIT.notSetUp, where);
      assert.match(check?.message ?? '', /only for a project, not for your user/, where);
      assert.ok(check?.message.includes(where), `${where}: ${check?.message}`);
      assert.match(check?.next ?? '', /koala connect claude-code/, where);
      assert.match(check?.next ?? '', /claude plugin uninstall koala@koalacode --scope <scope>/);
    }
    claude.set({ plugins: [project, HERE] });
    assert.equal(doctor()[0]?.result, 'passed');
    claude.set({ plugins: [HERE, { ...project, projectPath: other, enabled: false }] });
    assert.equal(doctor()[0]?.result, 'passed');
  });

  test('connect installs for the user when only a project install is there', async () => {
    const project = { ...HERE, scope: 'project', projectPath: box.repo };
    const claude = fakeClaude(box, { marketplaces: [MARKET], plugins: [project] });
    const result = await koala(['connect', 'claude-code', '--yes']);
    assert.equal(result.exit, 0, result.all);
    assert.deepEqual(claude.calls(), [VERSION, MARKETPLACES, PLUGINS, INSTALL, PLUGINS]);
    assert.match(result.stdout, /Claude Code is connected to koalacode\./);
  });

  test('flags a second plugin named koala', () => {
    fakeClaude(box, { plugins: [HERE, { ...HERE, id: 'koala@elsewhere' }] });
    const checks = doctor();
    assert.equal(checks[0]?.result, 'passed');
    assert.equal(checks[1]?.result, 'failed');
    assert.match(checks[1]?.message ?? '', /koala@elsewhere/);
  });

  test('connect copies the plugin to a cache: reported, with the way out', async () => {
    const claude = fakeClaude(box, { copy: true });
    const result = await koala(['connect', 'claude-code', '--yes']);
    assert.equal(result.exit, EXIT.notSetUp, result.all);
    assert.match(result.stdout, /copy of the koalacode plugin/);
    assert.equal(claude.state().plugins.length, 1);
  });
});
