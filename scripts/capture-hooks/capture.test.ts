/**
 * KC-202. Runs the real capture script as a child process. I/O in a temporary directory, no
 * network. Every value and data-like key below is a canary that must not come out.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const script = join(import.meta.dirname, 'capture.ts');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'kc-capture-')));
after(() => rmSync(base, { recursive: true, force: true }));

let counter = 0;
const freshDir = () => join(base, `out-${counter++}`);

function run(args: string[], input: string, envSessionId?: string) {
  const env = { ...process.env };
  delete env['CLAUDE_CODE_SESSION_ID'];
  if (envSessionId !== undefined) env['CLAUDE_CODE_SESSION_ID'] = envSessionId;
  const result = spawnSync(process.execPath, [script, ...args], {
    input,
    env,
    cwd: base,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
}

const outputs = (dir: string) =>
  existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')) : [];
const read = (dir: string) =>
  outputs(dir).map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')));

function canaries() {
  const seen: string[] = [];
  const s = (prefix = '') => {
    const value = `CANARY${seen.length}zz`;
    seen.push(value);
    return prefix + value;
  };
  const n = () => {
    const value = 918273645000 + seen.length;
    seen.push(String(value));
    return value;
  };
  return { seen, s, n };
}

function payload(toolName: string, c: ReturnType<typeof canaries>) {
  const { s, n } = c;
  return {
    session_id: s(),
    prompt_id: s(),
    transcript_path: s('/tmp/'),
    cwd: s('/tmp/'),
    hook_event_name: s(),
    permission_mode: s(),
    model: s(),
    agent_id: s(),
    agent_type: s(),
    tool_use_id: s(),
    tool_name: toolName,
    source: s(),
    reason: s(),
    prompt: s(),
    error: s(),
    last_assistant_message: s(),
    duration_ms: n(),
    [s('/tmp/key/')]: s(),
    [s('a key with spaces ')]: n(),
    mystery: { [s()]: s() },
    mcp_server: { name: s(), source: s(), [s('/k/')]: n() },
    background_tasks: [{ id: s(), [s('k k ')]: n() }],
    tool_input: {
      file_path: s('/tmp/'),
      command: s(),
      content: s(),
      timeout: n(),
      [s('/tmp/key/')]: s(),
      answers: { [s()]: s() },
      edits: [{ [s()]: n() }],
    },
    tool_response: { agentId: s(), stdout: s(), files: { [s()]: [s(), n()] } },
  };
}

for (const client of ['claude-code', 'codex']) {
  for (const tool of ['Bash', 'mcp__plugin_koala_koala__claim', 'CANARYtoolzz']) {
    test(`no value leaks: ${client}, ${tool}`, () => {
      const c = canaries();
      const input = payload(tool, c);
      if (tool !== 'Bash' || client === 'codex') {
        // Field names of unknown tools are data too, even when they look like identifiers.
        Object.assign(input.tool_input, { [c.s()]: 1 });
        Object.assign(input.tool_response, { [c.s()]: 1 });
      }
      const dir = freshDir();
      run([client, 'PreToolUse', dir], JSON.stringify(input), c.s());
      const names = readdirSync(dir);
      assert.equal(outputs(dir).length, 1);
      const written = names.map((name) => name + readFileSync(join(dir, name), 'utf8')).join('\n');
      for (const canary of [...c.seen, 'CANARY', '/tmp/key', 'spaces']) {
        assert.ok(!written.includes(canary), `leaked ${canary}`);
      }
    });
  }
}

test('files are 0600 and the directory 0700', () => {
  const dir = freshDir();
  run(['claude-code', 'Stop', dir], '{}');
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  for (const name of readdirSync(dir)) assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600);
});

test('tags match across payloads, differ between ids, and the env id is compared', () => {
  const dir = freshDir();
  run(['claude-code', 'SessionStart', dir], '{"session_id":"one"}', 'one');
  run(['claude-code', 'Stop', dir], '{"session_id":"one","agent_id":"two"}', 'other');
  run(['claude-code', 'SessionEnd', dir], '{"session_id":"one"}');
  const records = read(dir);
  const tags = records.map((r) => r.derived.tags.session_id);
  assert.equal(new Set(tags).size, 1);
  assert.match(tags[0], /^[0-9a-f]{12}$/);
  assert.notEqual(records.find((r) => r.event === 'Stop').derived.tags.agent_id, tags[0]);
  assert.deepEqual(
    Object.fromEntries(records.map((r) => [r.event, r.derived.envSessionIdMatches])),
    { SessionStart: true, Stop: false, SessionEnd: null },
  );
});

test('bad input is noted without being stored', () => {
  for (const [input, note] of [
    ['CANARY not json', 'not_json'],
    [JSON.stringify({ prompt: 'CANARY'.repeat(400_000) }), 'too_large'],
  ] as const) {
    const dir = freshDir();
    run(['claude-code', 'UserPromptSubmit', dir], input);
    assert.deepEqual(read(dir), [
      { capture: 1, client: 'claude-code', event: 'UserPromptSubmit', skipped: note },
    ]);
  }
});

test('bad arguments write nothing and say nothing', () => {
  const dir = freshDir();
  run(['CANARY', 'Stop', dir], '{}');
  run(['codex', 'CANARY', dir], '{}');
  run(['codex', 'Stop', 'relative-dir'], '{}');
  run([], '{}');
  assert.ok(!existsSync(dir));
  assert.ok(!existsSync(join(base, 'relative-dir')));
});

test('an output directory inside a git repository is refused, also through a link', () => {
  const repo = join(base, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  symlinkSync(repo, join(base, 'link'));
  for (const dir of [repo, join(repo, 'a', 'b'), join(base, 'link', 'c')]) {
    run(['claude-code', 'Stop', dir], '{}');
  }
  assert.deepEqual(readdirSync(repo), ['.git']);
});

test('an existing directory that others can read is left alone', () => {
  const dir = freshDir();
  mkdirSync(dir);
  chmodSync(dir, 0o755);
  run(['claude-code', 'Stop', dir], '{}');
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(statSync(dir).mode & 0o777, 0o755);
});
