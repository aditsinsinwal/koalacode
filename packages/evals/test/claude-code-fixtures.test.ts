/**
 * KC-202. Checks the synthetic Claude Code hook fixtures. Reads only the fixture folder.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { shapeRecord } from '../../../scripts/capture-hooks/shape.ts';

const root = join(import.meta.dirname, '..', 'fixtures', 'claude-code');
const EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'SessionEnd',
] as const;

type Payload = Record<string, unknown>;
const folders = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory());
const fixtures = folders.flatMap(({ name }) =>
  readdirSync(join(root, name)).map((file) => ({
    event: name as (typeof EVENTS)[number],
    path: `${name}/${file}`,
    payload: JSON.parse(readFileSync(join(root, name, file), 'utf8')) as Payload,
  })),
);
const of = (event: string) => fixtures.filter((f) => f.event === event).map((f) => f.payload);

test('there is a folder for every event and no other', () => {
  assert.deepEqual(folders.map((f) => f.name).sort(), [...EVENTS].sort());
});

test('each fixture names its folder and has the common fields', () => {
  for (const { event, path, payload } of fixtures) {
    assert.ok(path.endsWith('.json'), path);
    assert.equal(payload['hook_event_name'], event, path);
    for (const field of ['session_id', 'transcript_path', 'cwd']) {
      assert.equal(typeof payload[field], 'string', `${path}: ${field}`);
    }
    assert.match(String(payload['cwd']), /^\/tmp\/example\/repo/, path);
    assert.ok(!/\/(Users|home)\//.test(JSON.stringify(payload)), path);
  }
});

test('sources, reasons and tools are covered', () => {
  const values = (event: string, field: string) => new Set(of(event).map((p) => p[field]));
  assert.deepEqual(
    values('SessionStart', 'source'),
    new Set(['startup', 'resume', 'clear', 'compact', 'fork']),
  );
  assert.deepEqual(
    values('SessionEnd', 'reason'),
    new Set(['clear', 'resume', 'logout', 'prompt_input_exit', 'other']),
  );
  const tools = values('PreToolUse', 'tool_name');
  for (const tool of ['Read', 'Edit', 'Write', 'NotebookEdit', 'Bash', 'Glob', 'Grep', 'Agent']) {
    assert.ok(tools.has(tool), tool);
  }
  assert.ok([...tools].some((t) => String(t).startsWith('mcp__plugin_')));
  assert.ok(of('PreToolUse').some((p) => p['agent_id'] !== undefined));
  assert.ok(
    of('PreToolUse').some((p) => /\brm -rf\b/.test(JSON.stringify(p['tool_input']))),
    'a destructive command',
  );
});

test('no fixture value survives the shaper', () => {
  const strings = (value: unknown): string[] => {
    if (typeof value === 'string') return [value];
    if (typeof value === 'number') return [String(value)];
    if (typeof value !== 'object' || value === null) return [];
    return Object.values(value).flatMap(strings);
  };
  const leaves = (value: unknown): unknown[] =>
    typeof value === 'object' && value !== null ? Object.values(value).flatMap(leaves) : [value];
  for (const { event, path, payload } of fixtures) {
    const record = shapeRecord('claude-code', event, payload, {
      tag: () => '000000000000',
      envSessionId: undefined,
    });
    for (const leaf of leaves(record.shape)) {
      assert.match(String(leaf), /^(string|number|boolean|null|truncated)$/, path);
    }
    // Labels from closed lists (tool, source, reason) are recorded on purpose, as flag names.
    const { flags, ...derived } = record.derived;
    assert.ok(Object.values(flags).every((v) => v === true));
    const written = JSON.stringify([record.shape, derived]);
    for (const value of strings(payload)) {
      // Very short values and type names collide with the output's own words.
      if (value.length < 8) continue;
      assert.ok(!written.includes(value), `${path}: ${value}`);
    }
  }
});
