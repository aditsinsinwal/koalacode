// KC-205. Reads only synthetic Codex hook inputs from the evals fixture directory.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../fixtures/codex/', import.meta.url);
const sources = new Set(['startup', 'resume', 'clear', 'compact', 'fork']);
const modes = new Set(['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions']);

// Brief §4 selects the events. KC-204 describes their required and optional input fields.
const common = ['hook_event_name', 'session_id', 'cwd', 'transcript_path'];
const session = [...common, 'model', 'permission_mode'];
const turn = [...session, 'turn_id'];
const agent = ['agent_id', 'agent_type'];
const workspace = ['workspace_cwd', 'workspace_roots'];
const tool = [...turn, ...agent, 'tool_name', 'tool_input'];
const call = [...tool, ...workspace, 'tool_use_id', 'parent_tool_use_id', 'tool_target_is_remote'];
const stop = [...turn, ...workspace, 'last_assistant_message', 'stop_hook_active'];
const allowedFields = {
  SessionStart: [...session, 'source'],
  UserPromptSubmit: [...turn, ...agent, 'prompt'],
  PreToolUse: [...call, 'review_only'],
  PermissionRequest: tool,
  PostToolUse: [...call, 'tool_response'],
  SubagentStart: [...turn, ...agent],
  SubagentStop: [...stop, ...agent, 'agent_transcript_path'],
  Stop: stop,
  SessionEnd: [...common, 'reason'],
};

test('Codex fixtures cover exactly the events in brief §4', () => {
  const folders = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.deepEqual(folders.map((entry) => entry.name).sort(), Object.keys(allowedFields).sort());
});

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function filesFor(event: string) {
  return readdirSync(new URL(`${event}/`, root)).filter((name) => name.endsWith('.json'));
}

function readFixture(event: string, file: string) {
  const input: unknown = JSON.parse(readFileSync(new URL(`${event}/${file}`, root), 'utf8'));
  assert.ok(isObject(input));
  return input;
}

test('Codex SessionStart covers every source', () => {
  const actual = filesFor('SessionStart').map(
    (file) => readFixture('SessionStart', file)['source'],
  );
  assert.deepEqual(new Set(actual), sources);
});

// These two calls have matching post events. A review-only call need not have one.
for (const [file, toolName] of [
  ['bash.json', 'Bash'],
  ['subagent-mcp.json', 'mcp__synthetic__lookup'],
] as const) {
  test(`Codex PreToolUse and PostToolUse pair for ${file}`, () => {
    const pre = readFixture('PreToolUse', file);
    const post = readFixture('PostToolUse', file);
    for (const input of [pre, post]) {
      assert.equal(input['tool_name'], toolName);
      if (file === 'subagent-mcp.json') {
        for (const field of agent) assert.ok(Object.hasOwn(input, field), field);
      }
    }
    assert.equal(pre['tool_use_id'], post['tool_use_id'], 'tool_use_id');
  });
}

function syntheticPath(value: unknown) {
  assert.ok(
    typeof value === 'string' && /^synthetic-[a-z0-9_-]+$/.test(value),
    'expected a synthetic path',
  );
}

for (const [event, fields] of Object.entries(allowedFields)) {
  const files = filesFor(event);
  test(`${event} has Codex fixtures`, () => assert.ok(files.length > 0));
  for (const file of files) {
    test(`Codex ${event}/${file}`, () => {
      const input = readFixture(event, file);
      for (const key of Object.keys(input)) {
        assert.ok(fields.includes(key), `unexpected ${event} field: ${key}`);
      }
      assert.equal(input['hook_event_name'], event);
      const strings = (...fields: string[]) => {
        for (const field of fields) {
          const value = input[field];
          assert.ok(typeof value === 'string' && value.trim().length > 0, field);
        }
      };
      strings('session_id');
      syntheticPath(input['cwd']);
      if (input['transcript_path'] !== null) syntheticPath(input['transcript_path']);
      if (Object.hasOwn(input, 'workspace_cwd')) syntheticPath(input['workspace_cwd']);
      if (Object.hasOwn(input, 'workspace_roots')) {
        const roots = input['workspace_roots'];
        assert.ok(Array.isArray(roots));
        roots.forEach(syntheticPath);
      }
      if (event === 'SessionEnd') {
        assert.equal(input['reason'], 'other');
        return;
      }
      strings('model');
      const mode = input['permission_mode'];
      assert.ok(typeof mode === 'string' && modes.has(mode), 'permission_mode');
      if (event === 'SessionStart') return;
      strings('turn_id');
      for (const field of agent) {
        if (event === 'SubagentStart' || event === 'SubagentStop' || Object.hasOwn(input, field))
          strings(field);
      }
      switch (event) {
        case 'UserPromptSubmit':
          strings('prompt');
          break;
        case 'PreToolUse':
        case 'PermissionRequest':
        case 'PostToolUse': {
          strings('tool_name');
          assert.ok(Object.hasOwn(input, 'tool_input'));
          if (input['tool_name'] === 'Bash' || input['tool_name'] === 'apply_patch') {
            const args = input['tool_input'];
            assert.ok(isObject(args) && typeof args['command'] === 'string');
          }
          if (event !== 'PermissionRequest') strings('tool_use_id');
          if (event === 'PostToolUse') assert.ok(Object.hasOwn(input, 'tool_response'));
          break;
        }
        case 'SubagentStop':
        case 'Stop':
          if (event === 'SubagentStop' && input['agent_transcript_path'] !== null) {
            syntheticPath(input['agent_transcript_path']);
          }
          assert.ok(
            input['last_assistant_message'] === null ||
              typeof input['last_assistant_message'] === 'string',
          );
          assert.equal(typeof input['stop_hook_active'], 'boolean');
          break;
      }
    });
  }
}
