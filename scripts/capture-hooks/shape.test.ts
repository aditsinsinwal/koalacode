/** KC-202. Tests for the pure shaping logic. No I/O. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseArguments, shapeRecord } from './shape.ts';

const options = { tag: () => 'aaaaaaaaaaaa', envSessionId: undefined };
const shape = (payload: unknown, client: 'claude-code' | 'codex' = 'claude-code') =>
  shapeRecord(client, 'PreToolUse', payload, options);

test('values become type names', () => {
  const { shape: result } = shape({ a: 'x', b: 7, c: true, d: null, e: [1, 2, 'x'] });
  assert.deepEqual(result, {
    a: 'string',
    b: 'number',
    c: 'boolean',
    d: 'null',
    e: ['number', 'string'],
  });
});

test('keys that are not short plain identifiers become placeholders', () => {
  const { shape: result } = shape({ '/tmp/a.ts': 1, 'two words': 2, ['k'.repeat(41)]: 3, ok_1: 4 });
  assert.deepEqual(Object.keys(result as object), ['<key1>', '<key2>', '<key3>', 'ok_1']);
});

test('built-in tools keep their field names, one level deep', () => {
  const { shape: result } = shape({
    tool_name: 'Grep',
    tool_input: { pattern: 'x', '-i': true, answers: { alice: 'x' } },
  });
  assert.deepEqual((result as Record<string, unknown>)['tool_input'], {
    pattern: 'string',
    '-i': 'boolean',
    answers: { '<key1>': 'string' },
  });
});

test('MCP and unknown tools, and every Codex tool, lose their field names', () => {
  for (const [client, tool] of [
    ['claude-code', 'mcp__server__tool'],
    ['claude-code', 'SomethingNew'],
    ['codex', 'Bash'],
  ] as const) {
    const { shape: result } = shape(
      { tool_name: tool, tool_input: { alice: 'x' }, tool_response: [{ bob: 1 }] },
      client,
    );
    const record = result as Record<string, unknown>;
    assert.deepEqual(record['tool_input'], { '<key1>': 'string' });
    assert.deepEqual(record['tool_response'], [{ '<key1>': 'number' }]);
  }
});

test('objects under unknown fields lose their keys, documented ones keep them', () => {
  const { shape: result } = shape({
    mcp_server: { name: 'x', source: 'y' },
    background_tasks: [{ id: 'x' }],
    mystery: { alice: 1 },
  });
  assert.deepEqual(result, {
    mcp_server: { name: 'string', source: 'string' },
    background_tasks: [{ id: 'string' }],
    mystery: { '<key1>': 'number' },
  });
});

test('derived facts answer the unknowns without values', () => {
  const { derived } = shapeRecord(
    'claude-code',
    'PostToolUse',
    {
      hook_event_name: 'PostToolUse',
      session_id: 'abc',
      agent_id: 'has space',
      tool_use_id: 'x'.repeat(65),
      cwd: '/tmp/example/repo',
      tool_name: 'Agent',
      tool_input: { path: 'relative/dir' },
      tool_response: { agentId: 'def' },
    },
    { tag: (value) => (value === 'abc' ? '111111111111' : '222222222222'), envSessionId: 'abc' },
  );
  assert.deepEqual(derived, {
    eventNameMatches: true,
    flags: { 'tool:Agent': true },
    idFits: {
      session_id: true,
      agent_id: false,
      tool_use_id: false,
      'tool_response.agentId': true,
    },
    tags: {
      session_id: '111111111111',
      agent_id: '222222222222',
      tool_use_id: '222222222222',
      'tool_response.agentId': '222222222222',
    },
    absolute: { cwd: true, 'tool_input.path': false },
    envSessionIdMatches: true,
  });
});

test('flags come only from closed lists, and a missing env id is unknown', () => {
  const { derived } = shape({ tool_name: 'mcp__plugin_a_b__c', source: 'nope', reason: 'other' });
  assert.deepEqual(derived.flags, {
    'tool:mcp': true,
    'tool:mcp_plugin': true,
    'reason:other': true,
  });
  assert.equal(derived.envSessionIdMatches, null);
});

test('deep and wide input is cut off', () => {
  let deep: unknown = 'x';
  for (let i = 0; i < 5000; i++) deep = [deep];
  const wide = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, i]));
  const text = JSON.stringify(shape({ deep, wide }));
  assert.ok(text.length < 5000, `${text.length}`);
});

test('arguments are checked against closed lists', () => {
  assert.deepEqual(parseArguments(['codex', 'Stop', '/tmp/out']), {
    ok: true,
    value: { client: 'codex', event: 'Stop', outputDir: '/tmp/out' },
  });
  for (const args of [
    [],
    ['other', 'Stop', '/tmp/out'],
    ['codex', '../Stop', '/tmp/out'],
    ['codex', 'Stop', 'relative'],
    ['codex', 'Stop', '/tmp/out', 'extra'],
  ]) {
    assert.deepEqual(parseArguments(args), { ok: false, code: 'bad_arguments' });
  }
});
