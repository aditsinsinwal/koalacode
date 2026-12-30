/**
 * KC-220. The plugin as installed: the commands in `hooks.json` and `.mcp.json`, run as processes.
 *
 * Purity: I/O. Temporary directory and loopback only. No keychain tool is on the processes' PATH, so
 * the token is in the file store.
 * Reads: the plugin's configuration and its own temporary files.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { saveConnection } from 'koalacode/config';
import { sandbox, TOKEN } from '../../cli/test/sandbox.ts';
import { startStub } from '../../cli/test/stub-server.ts';
import { TOOLS } from '../../mcp/src/tools.ts';

const plugin = join(import.meta.dirname, '..', 'plugin');
const config = (name: string) => JSON.parse(readFileSync(join(plugin, name), 'utf8'));
// biome-ignore lint/suspicious/noTemplateCurlyInString: the plugin's own placeholder
const PLACEHOLDER = '${CLAUDE_PLUGIN_ROOT}';
/** KC-225. What `hooks.json` runs: the generated file. Never edited by hand. */
const GENERATED = `${PLACEHOLDER}/hooks/koala-hook.mjs`;
/**
 * KC-225. `npm test` runs the hooks as `hooks.json` gives them. The inlined suite
 * (`adapter-shared/test/inlined-suite.test.ts`) sets this to run them from the TypeScript source.
 */
const fromSource = process.env['KC_HOOK_FROM_SOURCE'] === '1';
const expand = (text: string) =>
  (fromSource && text === GENERATED ? join(plugin, '..', 'src', 'main.ts') : text).replaceAll(
    PLACEHOLDER,
    plugin,
  );
const { hooks } = config('hooks/hooks.json');

const stub = await startStub();
const box = sandbox();
const unjoined = sandbox();
// The processes under test get the network guard too.
for (const each of [box, unjoined]) each.env['NODE_OPTIONS'] = process.env['NODE_OPTIONS'];
const data = join(box.root, 'plugin-data');
after(() => {
  box.remove();
  unjoined.remove();
  stub.close();
});
const saved = saveConnection(
  box.repo,
  {
    serverUrl: stub.url,
    token: TOKEN,
    room: { id: 'r_1', name: 'Harbour app' },
    member: { id: 'm_sam', name: 'sam' },
    expiresAt: null,
  },
  { env: box.env, platform: process.platform },
);
assert.deepEqual(saved, { ok: true, value: { tokenStore: 'file' } });

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

function start(args: string[], env: NodeJS.ProcessEnv, input: string | null): Promise<Ran> {
  const child = spawn(process.execPath, args.map(expand), { env, cwd: box.root });
  const ran: Ran = { code: null, stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => {
    ran.stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    ran.stderr += chunk;
  });
  child.stdin.on('error', () => {});
  if (input !== null) child.stdin.end(input);
  const stuck = setTimeout(() => child.kill('SIGKILL'), 20_000);
  return new Promise((resolve) =>
    child.on('close', (code) => {
      clearTimeout(stuck);
      resolve({ ...ran, code });
    }),
  );
}

/** Runs the command `hooks.json` gives for `event`. */
function hook(
  event: string,
  payload: object | string | null,
  env: NodeJS.ProcessEnv = { ...box.env, CLAUDE_PLUGIN_DATA: data },
): Promise<Ran> {
  const [{ command, args }] = hooks[event].at(-1).hooks;
  assert.equal(command, 'node');
  const text = typeof payload === 'string' || payload === null ? payload : JSON.stringify(payload);
  return start(args, env, text);
}

const call = (cwd: string, tool_name = 'Bash') => ({
  session_id: 'session-1',
  cwd,
  hook_event_name: 'PreToolUse',
  tool_name,
  tool_input: tool_name === 'Bash' ? { command: 'ls' } : { file_path: join(cwd, 'a') },
  tool_use_id: 'toolu_1',
});
/** A loaded machine can miss the hook's 800 ms. Ask again until the stub's answer gets through. */
async function answered(payload: object): Promise<Ran> {
  let ran = await hook('PreToolUse', payload);
  for (let tries = 0; tries < 5 && /cannot be reached/.test(ran.stdout); tries += 1) {
    ran = await hook('PreToolUse', payload);
  }
  return ran;
}

const SILENT: Ran = { code: 0, stdout: '', stderr: '' };
const reason = (ran: Ran) => JSON.parse(ran.stdout).hookSpecificOutput.permissionDecisionReason;

test('the plugin is named koala and registers every handled event with a timeout', () => {
  assert.equal(config('.claude-plugin/plugin.json').name, 'koala');
  assert.deepEqual(Object.keys(config('.mcp.json').mcpServers), ['koala']);
  assert.deepEqual(Object.keys(hooks), [
    'SessionStart',
    'UserPromptSubmit',
    'PreToolUse',
    'PostToolUse',
    'PostToolUseFailure',
    'SubagentStart',
    'SubagentStop',
    'Stop',
    'SessionEnd',
  ]);
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of groups as { hooks: { args: string[]; timeout: number }[] }[]) {
      assert.equal(group.hooks[0]?.args[0], GENERATED);
      assert.equal(group.hooks[0]?.args[1], event);
      assert.equal(group.hooks[0]?.timeout, 5);
    }
  }
  // Reads and everything else are split, and only the second blocks when the hook itself fails.
  const [reads, rest] = hooks.PreToolUse;
  assert.equal(reads.matcher, 'Read|Glob|Grep');
  const writing = ['Bash', 'Edit', 'Write', 'NotebookEdit', 'PowerShell', 'Monitor'];
  for (const tool of [...writing, 'ReadMcpResourceTool', 'mcp__a__b', 'Reader', 'Read|Glob']) {
    assert.ok(new RegExp(rest.matcher).test(tool), tool);
  }
  for (const tool of ['Read', 'Glob', 'Grep'])
    assert.ok(!new RegExp(rest.matcher).test(tool), tool);
  assert.equal(reads.hooks[0].onFailure, undefined);
  assert.equal(rest.hooks[0].onFailure, 'block');
  // Claude Code ignores `onFailure` on an async hook, and an async hook cannot deny anything.
  for (const groups of Object.values(hooks) as { hooks: object[] }[][]) {
    for (const group of groups) assert.ok(!('async' in (group.hooks[0] ?? {})));
  }
});

test('where there is no room, every hook is silent and nothing is sent or kept', async () => {
  const env = { ...unjoined.env, CLAUDE_PLUGIN_DATA: data };
  const plain = join(unjoined.root, 'plain');
  mkdirSync(plain);
  for (const cwd of [unjoined.repo, plain]) {
    for (const event of Object.keys(hooks)) {
      assert.deepEqual(await hook(event, call(cwd), env), SILENT, event);
    }
  }
  assert.deepEqual(
    await hook('PreToolUse', 'not json', { ...env, CLAUDE_PROJECT_DIR: plain }),
    SILENT,
  );
  assert.deepEqual(await hook('PreToolUse', call(plain), unjoined.env), SILENT);
  assert.equal(stub.seen.length, 0);
  assert.throws(() => readdirSync(data));
});

test('a decision goes to the saved room, and a denial comes back', async () => {
  assert.deepEqual(await answered(call(box.repo)), SILENT);
  assert.ok(stub.seen.some((seen) => seen.endpoint === 'POST /v1/decide'));
  assert.ok(readdirSync(data).includes('sessions'));

  const error = { code: 'leaseHeld', params: {}, message: 'Sam holds it.', next: 'Wait.' };
  stub.replies.set('POST /v1/decide', { body: { decision: 'deny', error } });
  const ran = await answered(call(box.repo));
  stub.replies.delete('POST /v1/decide');
  assert.equal(ran.code, 0);
  assert.match(reason(ran), /Sam holds it\. Wait\./);
  assert.ok(!`${ran.stdout}${ran.stderr}`.includes(TOKEN));
});

test('without a data folder, or with an unfinished payload, only a read goes ahead', async () => {
  const before = stub.seen.length;
  const write = await hook('PreToolUse', call(box.repo), box.env);
  assert.equal(write.code, 2);
  assert.match(write.stderr, /koala doctor/);
  assert.deepEqual(await hook('PreToolUse', call(box.repo, 'Read'), box.env), SILENT);
  assert.deepEqual(await hook('Stop', call(box.repo), box.env), SILENT);
  const env = { ...box.env, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: box.repo };
  assert.equal((await hook('PreToolUse', '{"cwd":', env)).code, 2);
  // From outside, the room is still found by the file or by the folder the session started in.
  const outside = join(box.root, 'outside-no-data');
  mkdirSync(outside, { recursive: true });
  const started = { ...box.env, CLAUDE_PROJECT_DIR: box.repo };
  const file = join(box.repo, 'src', 'a.ts');
  const edit = { ...call(outside, 'Edit'), tool_input: { file_path: file, old_string: 'a' } };
  const touch = { ...call(outside), tool_input: { command: `touch ${file}` } };
  assert.equal((await hook('PreToolUse', edit, started)).code, 2);
  assert.equal((await hook('PreToolUse', touch, started)).code, 2);
  // In a session that also started outside, the file's own path finds the room.
  const away = { ...box.env, CLAUDE_PROJECT_DIR: outside };
  assert.equal((await hook('PreToolUse', edit, away)).code, 2);
  assert.equal(stub.seen.length, before);
});

test('a stdin left open does not hang the hook', async () => {
  const ran = await hook('PreToolUse', null, {
    ...box.env,
    CLAUDE_PLUGIN_DATA: data,
    CLAUDE_PROJECT_DIR: box.repo,
  });
  assert.equal(ran.code, 2);
});

test('git failing inside a repository is not mistaken for a folder with no room', async () => {
  const broken = join(box.root, 'broken');
  mkdirSync(broken);
  writeFileSync(join(broken, '.git'), 'gitdir: /nonexistent\n');
  const ran = await hook('PreToolUse', call(broken));
  assert.match(reason(ran), /./);
});

test('the MCP server the plugin names starts and reaches the room', async () => {
  const { command, args, env } = config('.mcp.json').mcpServers.koala;
  assert.equal(command, 'node');
  const request = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'room_status', arguments: {} },
  };
  const ran = await start(
    args,
    { ...box.env, ...env, CLAUDE_CODE_SESSION_ID: 's_1', CLAUDE_PROJECT_DIR: box.repo },
    `${JSON.stringify(request)}\n`,
  );
  assert.equal(JSON.parse(ran.stdout).result.isError, undefined);
  assert.equal(stub.seen.at(-1)?.headers['koala-client'], 'claude-code');
});

test('outside the repository, edits to its files and commands still reach its room', async () => {
  const error = { code: 'leaseHeld', params: {}, message: 'Sam holds it.', next: 'Wait.' };
  stub.replies.set('POST /v1/decide', { body: { decision: 'deny', error } });
  const outside = join(box.root, 'outside');
  const nested = join(box.repo, 'vendor', 'sub');
  mkdirSync(outside, { recursive: true });
  mkdirSync(nested, { recursive: true });
  box.git(['init', '-q'], nested);
  const file = join(box.repo, 'src', 'a.ts');
  mkdirSync(join(box.repo, 'src'), { recursive: true });
  writeFileSync(file, 'a\n');
  const edit = (cwd: string, path = file) => ({
    ...call(cwd, 'Edit'),
    tool_input: { file_path: path, old_string: 'a', new_string: 'b' },
  });
  const touch = (cwd: string) => ({ ...call(cwd), tool_input: { command: `touch ${file}` } });
  const env = { ...box.env, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: box.repo };
  const started = { ...box.env, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: outside };
  const gone = join(box.root, 'gone');
  // Links (KC-220 B1): to the repository, to a folder in it, and to a file in it, there or not yet.
  const linked = join(box.root, 'linked-repo');
  symlinkSync(box.repo, linked);
  const into = join(outside, 'into-src');
  symlinkSync(join(box.repo, 'src'), into);
  const other = join(box.root, 'other');
  mkdirSync(other);
  box.git(['init', '-q'], other);
  symlinkSync(join(box.repo, 'src'), join(other, 'joined-src'));
  symlinkSync(file, join(outside, 'file-link.ts'));
  symlinkSync(join(box.repo, 'src', 'new.ts'), join(outside, 'new-link.ts'));
  const unset = { ...box.env, CLAUDE_PLUGIN_DATA: data };
  const inLink = { ...box.env, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: linked };
  const inOther = { ...box.env, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: other };
  for (const [name, payload, where] of [
    ['an edit from a plain folder', edit(outside), env],
    ['an edit from a session that started outside', edit(outside), started],
    ['a command from a plain folder', touch(outside), env],
    ['an edit from an unjoined repository inside', edit(nested), env],
    ['a command from an unjoined repository inside', touch(nested), env],
    ['an edit from a folder that is gone', edit(gone), env],
    ['a command from a folder that is gone', touch(gone), env],
    ['a command from a working folder that links to the repository', touch(linked), unset],
    ['a command in a session that started in a link to the repository', touch(outside), inLink],
    ['an edit of a file through a folder link', edit(outside, join(into, 'a.ts')), started],
    ['an edit of a new file through a folder link', edit(outside, join(into, 'b.ts')), started],
    [
      "an edit through an unjoined repository's own link",
      edit(other, join(other, 'joined-src', 'a.ts')),
      inOther,
    ],
    ['an edit of a link to a file', edit(outside, join(outside, 'file-link.ts')), started],
    [
      'an edit of a link to a file not yet made',
      edit(outside, join(outside, 'new-link.ts')),
      started,
    ],
  ] as const) {
    let ran = await hook('PreToolUse', payload, where);
    for (let tries = 0; tries < 5 && /cannot be reached/.test(ran.stdout); tries += 1) {
      ran = await hook('PreToolUse', payload, where);
    }
    assert.equal(ran.code, 0, name);
    assert.match(reason(ran), /Sam holds it\. Wait\./, name);
  }
  stub.replies.delete('POST /v1/decide');
  // A command from outside, in a session that also started outside, has no room to ask.
  const before = stub.seen.length;
  assert.deepEqual(await hook('PreToolUse', touch(outside), started), SILENT);
  assert.equal(stub.seen.length, before);
});

test('a slow keychain cannot outlast the hook', {
  skip: !['darwin', 'linux'].includes(process.platform),
}, async () => {
  const slow = sandbox(['security', 'secret-tool']);
  after(() => slow.remove());
  slow.env['NODE_OPTIONS'] = process.env['NODE_OPTIONS'];
  const connection = {
    serverUrl: stub.url,
    token: TOKEN,
    room: { id: 'r_2', name: 'Slow keychain' },
    member: { id: 'm_sam', name: 'sam' },
    expiresAt: null,
  };
  const system = { env: slow.env, platform: process.platform };
  assert.equal(saveConnection(slow.repo, connection, system).ok, true);
  // From here the keychain answers after 8 seconds: longer than Claude Code waits for a hook.
  for (const tool of ['security', 'secret-tool']) {
    writeFileSync(join(slow.bin, tool), `#!${process.execPath}\nsetTimeout(() => {}, 8000);\n`);
  }
  const env = { ...slow.env, CLAUDE_PLUGIN_DATA: join(slow.root, 'data') };
  const startedAt = performance.now();
  const ran = await hook('PreToolUse', call(slow.repo, 'Edit'), env);
  const took = performance.now() - startedAt;
  assert.ok(took < 4_500, `took ${Math.round(took)} ms`);
  // The room cannot be asked, so its fail mode decides: a room never reached is closed.
  assert.equal(ran.code, 0);
  assert.match(reason(ran), /reach/i);
});

/**
 * Puts a `git` in front of the real one that waits `ms` before running it. Each start is logged
 * with the folder it runs in, in the file this returns.
 */
function slowGit(bin: string, ms: number): string {
  const git = join(bin, 'git');
  const real = readlinkSync(git);
  const log = join(bin, '..', 'git-starts.log');
  // The link only: writing through it would change the real git.
  rmSync(git);
  const run = `require('node:child_process').spawnSync(${JSON.stringify(real)}, process.argv.slice(2), { stdio: 'inherit' })`;
  const note = `require('node:fs').appendFileSync(${JSON.stringify(log)}, process.cwd() + '\\n')`;
  writeFileSync(
    git,
    `#!${process.execPath}\n${note};\nsetTimeout(() => process.exit(${run}.status ?? 1), ${ms});\n`,
    { mode: 0o755 },
  );
  return log;
}

/** The folders the slow `git` was started in, in order. */
const gitStarts = (log: string): string[] =>
  existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];

/** A repository joined to the stub room, in its own sandbox. */
function joinedSandbox(name: string) {
  const slow = sandbox();
  after(() => slow.remove());
  slow.env['NODE_OPTIONS'] = process.env['NODE_OPTIONS'];
  const connection = {
    serverUrl: stub.url,
    token: TOKEN,
    room: { id: 'r_3', name },
    member: { id: 'm_sam', name: 'sam' },
    expiresAt: null,
  };
  const system = { env: slow.env, platform: process.platform };
  assert.equal(saveConnection(slow.repo, connection, system).ok, true);
  return slow;
}

test('a slow git cannot outlast the hook', {
  skip: !['darwin', 'linux'].includes(process.platform),
}, async () => {
  const slow = joinedSandbox('Slow git');
  // From here git answers after 8 seconds: longer than Claude Code waits for a hook.
  slowGit(slow.bin, 8_000);
  const env = { ...slow.env, CLAUDE_PLUGIN_DATA: join(slow.root, 'data') };
  const startedAt = performance.now();
  const ran = await hook('PreToolUse', call(slow.repo, 'Edit'), env);
  const took = performance.now() - startedAt;
  assert.ok(took < 4_500, `took ${Math.round(took)} ms`);
  assert.equal(ran.code, 0);
  assert.match(reason(ran), /reach/i);
});

test('several slow lookups share one time budget', {
  skip: !['darwin', 'linux'].includes(process.platform),
}, async () => {
  const slow = joinedSandbox('Three lookups');
  // The file and the working folder are in two unjoined repositories, so three folders are tried.
  const first = join(slow.root, 'first');
  const second = join(slow.root, 'second');
  for (const folder of [first, second]) {
    mkdirSync(folder);
    slow.git(['init', '-q'], folder);
  }
  // Each git run fits in 2 seconds, so a limit per run would let three of them take over 4.5.
  const log = slowGit(slow.bin, 1_300);
  const env = {
    ...slow.env,
    CLAUDE_PLUGIN_DATA: join(slow.root, 'data'),
    CLAUDE_PROJECT_DIR: slow.repo,
  };
  const payload = {
    ...call(second, 'Edit'),
    tool_input: { file_path: join(first, 'a.ts'), old_string: 'a', new_string: 'b' },
  };
  const startedAt = performance.now();
  const ran = await hook('PreToolUse', payload, env);
  const took = performance.now() - startedAt;
  // The budget ran out in the second folder, so the third was never looked up.
  assert.ok(gitStarts(log).length > 0);
  assert.ok(!gitStarts(log).includes(slow.repo), `git ran in ${gitStarts(log).join(', ')}`);
  assert.ok(took < 4_500, `took ${Math.round(took)} ms`);
  // The budget ran out inside a repository, so the lookup failed and the room's fail mode decides.
  assert.equal(ran.code, 0);
  assert.match(reason(ran), /reach/i);
});

test('a lookup after the budget is spent is still limited', {
  skip: !['darwin', 'linux'].includes(process.platform),
}, async () => {
  const slow = joinedSandbox('Spent budget');
  // The file and the working folder are in two plain folders, so the search goes on past the first.
  const first = join(slow.root, 'plain-first');
  const second = join(slow.root, 'plain-second');
  for (const folder of [first, second]) mkdirSync(folder);
  // The first run uses up the 2 seconds. Each later run must be stopped at once, not given 8 s.
  slowGit(slow.bin, 8_000);
  const env = {
    ...slow.env,
    CLAUDE_PLUGIN_DATA: join(slow.root, 'data'),
    CLAUDE_PROJECT_DIR: slow.repo,
  };
  const payload = {
    ...call(second, 'Edit'),
    tool_input: { file_path: join(first, 'a.ts'), old_string: 'a', new_string: 'b' },
  };
  const startedAt = performance.now();
  const ran = await hook('PreToolUse', payload, env);
  const took = performance.now() - startedAt;
  assert.ok(took < 4_500, `took ${Math.round(took)} ms`);
  assert.equal(ran.code, 0);
  assert.match(reason(ran), /cannot be reached/);
});

test('an unreachable server follows the room fail mode', async () => {
  // The room said `open-reads` when the session registered.
  stub.close();
  const write = await hook('PreToolUse', call(box.repo));
  assert.equal(write.code, 0);
  assert.match(reason(write), /reach/i);
  assert.deepEqual(await hook('PreToolUse', call(box.repo, 'Read')), SILENT);
  // A room never reached is closed, for reads too.
  rmSync(data, { recursive: true, force: true });
  assert.match(reason(await hook('PreToolUse', call(box.repo, 'Read'))), /reach/i);
});

test('the /koala skill is typed by the member only and names only real koalacode tools (KC-242)', () => {
  const text = readFileSync(join(plugin, 'skills', 'koala', 'SKILL.md'), 'utf8');
  const [, front = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
  assert.match(front, /^name: koala$/m);
  assert.match(front, /^disable-model-invocation: true$/m);
  for (const sub of ['status', 'claim', 'handoff', 'nudge', 'approve', 'task']) {
    assert.match(body, new RegExp(`^- \`${sub}[ \`]`, 'm'), sub);
  }
  const named = new Set(TOOLS.map((tool) => tool.name));
  const used = [...body.matchAll(/`([a-z]+_[a-z_]+)`/g)].map(([, name]) => name);
  assert.ok(used.length >= 8);
  for (const name of used) assert.ok(named.has(name as string), `${name} is not a koalacode tool`);
  // A person decides approvals in their own terminal; the skill never runs `koala` itself.
  assert.match(body, /Never run the `koala` command/);
  assert.match(body, /`koala approve <approval-id>`/);
});
