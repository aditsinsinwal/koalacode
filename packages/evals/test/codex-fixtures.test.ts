// KC-205. Reads only synthetic Codex hook inputs from the evals fixture directory.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../fixtures/codex/', import.meta.url);
const events = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'SessionEnd',
];

test('Codex fixtures cover exactly the KC-204 events', () => {
  const folders = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.deepEqual(folders.map((entry) => entry.name).sort(), [...events].sort());
});

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

for (const event of events) {
  const folder = new URL(`${event}/`, root);
  const files = readdirSync(folder).filter((name) => name.endsWith('.json'));
  test(`${event} has Codex fixtures`, () => assert.ok(files.length > 0));
  for (const file of files) {
    test(`Codex ${event}/${file}`, () => {
      const input: unknown = JSON.parse(readFileSync(new URL(file, folder), 'utf8'));
      assert.ok(isObject(input));
      assert.equal(input['hook_event_name'], event);
      const strings = (...fields: string[]) => {
        for (const field of fields) {
          const value = input[field];
          assert.ok(typeof value === 'string' && value.trim().length > 0, field);
        }
      };
      const nullable = (field: string) => {
        assert.ok(input[field] === null || typeof input[field] === 'string', field);
      };
      strings('session_id', 'cwd');
      nullable('transcript_path');
      if (event === 'SessionEnd') {
        assert.equal(input['reason'], 'other');
        return;
      }
      strings('model', 'permission_mode');
      if (event === 'SessionStart') {
        assert.ok(
          ['startup', 'resume', 'clear', 'compact', 'fork'].some(
            (source) => source === input['source'],
          ),
        );
        return;
      }
      strings('turn_id');
      for (const field of ['agent_id', 'agent_type']) {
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
          if (event === 'PermissionRequest') assert.ok(!Object.hasOwn(input, 'tool_use_id'));
          else strings('tool_use_id');
          if (event === 'PostToolUse') assert.ok(Object.hasOwn(input, 'tool_response'));
          break;
        }
        case 'SubagentStop':
        case 'Stop':
          if (event === 'SubagentStop') nullable('agent_transcript_path');
          nullable('last_assistant_message');
          assert.equal(typeof input['stop_hook_active'], 'boolean');
          break;
      }
    });
  }
}
