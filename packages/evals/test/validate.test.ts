/** KC-203. The strict scenario validator. Reads the example scenario, nothing else. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseScenario, validateScenario } from '../src/index.ts';

const text = readFileSync(new URL('../scenarios/lease-race.json', import.meta.url), 'utf8');

// biome-ignore lint/suspicious/noExplicitAny: tests break the document in arbitrary ways.
type Loose = any;

function refuses(change: (s: Loose) => void, code: string, at: string): void {
  const doc: Loose = JSON.parse(text);
  change(doc);
  assert.deepEqual(validateScenario(doc), { ok: false, code, at });
}

test('the example scenario is valid and returned unchanged', () => {
  assert.deepEqual(parseScenario(text), { ok: true, value: JSON.parse(text) });
});

test('text that is not JSON and values that are not objects are refused', () => {
  assert.deepEqual(parseScenario('{'), { ok: false, code: 'invalidJson', at: '$' });
  for (const value of [null, undefined, 1, 'x', []]) {
    assert.deepEqual(validateScenario(value), { ok: false, code: 'wrongType', at: '$' });
  }
});

test('unknown fields are refused at every level', () => {
  refuses((s) => (s.extra = 1), 'unknownField', '$.extra');
  refuses((s) => (s.room.extra = 1), 'unknownField', '$.room.extra');
  refuses((s) => (s.room.settings.extra = 1), 'unknownField', '$.room.settings.extra');
  refuses((s) => (s.room.members[0].token = 'x'), 'unknownField', '$.room.members[0].token');
  refuses((s) => (s.clients[0].model = 'x'), 'unknownField', '$.clients[0].model');
  refuses((s) => (s.steps[0].expect.code = null), 'unknownField', '$.steps[0].expect.code');
  refuses(
    (s) => (s.steps[0].expect.events[0].ts = 'x'),
    'unknownField',
    '$.steps[0].expect.events[0].ts',
  );
});

test('a __proto__ field is an unknown field', () => {
  const doc = text.replace('"format"', '"__proto__": {}, "format"');
  assert.deepEqual(parseScenario(doc), { ok: false, code: 'unknownField', at: '$.__proto__' });
});

test('nothing is coerced', () => {
  refuses(
    (s) => (s.room.settings.briefTokenBudget = '1500'),
    'wrongType',
    '$.room.settings.briefTokenBudget',
  );
  refuses((s) => (s.steps = {}), 'wrongType', '$.steps');
  refuses((s) => (s.title = 5), 'wrongType', '$.title');
});

test('missing fields and empty lists are refused, so nothing passes by checking nothing', () => {
  refuses((s) => delete s.format, 'missingField', '$.format');
  refuses((s) => delete s.steps[0].expect, 'missingField', '$.steps[0].expect');
  refuses((s) => delete s.steps[0].expect.events, 'missingField', '$.steps[0].expect.events');
  refuses((s) => (s.steps = []), 'badValue', '$.steps');
});

test('values outside the contract are refused', () => {
  refuses((s) => (s.format = 'koalacode-scenario-2'), 'badValue', '$.format');
  refuses((s) => (s.room.members[1].role = 'admin'), 'badValue', '$.room.members[1].role');
  refuses((s) => (s.steps[0].kind = 'shell'), 'badValue', '$.steps[0].kind');
  refuses(
    (s) => (s.steps[0].expect.events[0].kind = 'session.begun'),
    'badValue',
    '$.steps[0].expect.events[0].kind',
  );
  refuses((s) => (s.steps[3].expect.code = 'nope'), 'badValue', '$.steps[3].expect.code');
  refuses((s) => (s.steps[2].path = 'http://example.test/v1/x'), 'badValue', '$.steps[2].path');
  refuses((s) => (s.room.members[0].role = 'contributor'), 'badValue', '$.room.members');
});

test('references must name something declared, once', () => {
  refuses((s) => (s.clients[0].member = 'zed'), 'unknownReference', '$.clients[0].member');
  refuses((s) => (s.steps[0].client = 'zed'), 'unknownReference', '$.steps[0].client');
  refuses(
    (s) => (s.steps[0].expect.events[0].on_behalf_of = 'human:zed'),
    'unknownReference',
    '$.steps[0].expect.events[0].on_behalf_of',
  );
  refuses(
    (s) => (s.steps[0].expect.events[0].actor_id = 'agent:codex:s_ana'),
    'unknownReference',
    '$.steps[0].expect.events[0].actor_id',
  );
  refuses((s) => (s.room.members[1].name = 'ana'), 'duplicate', '$.room.members[1].name');
  refuses((s) => (s.clients[1].sessionId = 's_ana'), 'duplicate', '$.clients[1].sessionId');
  refuses((s) => (s.steps[1].id = 'ana-starts'), 'duplicate', '$.steps[1].id');
});

test('an api step is made as exactly one of a client or a member', () => {
  refuses((s) => (s.steps[2].member = 'ana'), 'badValue', '$.steps[2]');
  refuses((s) => delete s.steps[2].client, 'badValue', '$.steps[2]');
});

test('a Claude Code payload must carry its own session id', () => {
  refuses(
    (s) => (s.steps[0].payload.session_id = 's_sam'),
    'badValue',
    '$.steps[0].payload.session_id',
  );
});

const stop = { id: 'down', kind: 'control', control: 'stop-server', expect: { events: [] } };
const start = { id: 'up', kind: 'control', control: 'start-server', expect: { events: [] } };

test('a stopped server must be started again, and records nothing while down', () => {
  const doc: Loose = JSON.parse(text);
  doc.steps.push(stop, start);
  assert.equal(validateScenario(doc).ok, true);
  refuses((s) => s.steps.push(stop), 'badValue', '$.steps');
  refuses((s) => s.steps.push(start), 'badValue', '$.steps[6].control');
  refuses(
    (s) => s.steps.splice(0, 0, stop) && s.steps.push(start),
    'badValue',
    '$.steps[1].expect.events',
  );
});

test('canaries are plain tokens, so escaping cannot hide them', () => {
  refuses(
    (s) => (s.steps[0].expect.absent = ['two words']),
    'badValue',
    '$.steps[0].expect.absent[0]',
  );
});

test('advance-time needs a positive whole number of seconds', () => {
  const advance = { id: 't', kind: 'control', control: 'advance-time', expect: { events: [] } };
  refuses((s) => s.steps.push(advance), 'missingField', '$.steps[6].seconds');
  refuses((s) => s.steps.push({ ...advance, seconds: 1.5 }), 'badValue', '$.steps[6].seconds');
});
