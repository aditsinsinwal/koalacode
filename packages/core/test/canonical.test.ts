/** KC-101. Canonical JSON (RFC 8785), so that everyone hashes the same bytes. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalJson, type InputProblem } from '../src/index.ts';
import { deepFreeze, refused } from './helpers.ts';

test('the example in RFC 8785 section 3.2.2', () => {
  const input: unknown = JSON.parse(String.raw`{
    "numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],
    "string": "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/",
    "literals": [null, true, false]
  }`);
  const expected = [
    '{"literals":[null,true,false],',
    '"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],',
    String.raw`"string":"€$\u000f\nA'B\"\\\\\"/"}`,
  ].join('');
  assert.deepEqual(canonicalJson(input), { ok: true, value: expected });
});

test('the key order in RFC 8785 section 3.2.3: UTF-16 units, not code points', () => {
  const input = {
    '\u20ac': 'Euro Sign',
    '\r': 'Carriage Return',
    '\ufb33': 'Hebrew Letter Dalet With Dagesh',
    '1': 'One',
    '\ud83d\ude00': 'Emoji: Grinning Face',
    '\u0080': 'Control',
    '\u00f6': 'Latin Small Letter O With Diaeresis',
  };
  const result = canonicalJson(input);
  assert.ok(result.ok);
  assert.deepEqual(result.value.match(/(?<=:")[^"]+/g), [
    'Carriage Return',
    'One',
    'Control',
    'Latin Small Letter O With Diaeresis',
    'Euro Sign',
    'Emoji: Grinning Face',
    'Hebrew Letter Dalet With Dagesh',
  ]);
});

test('plain values', () => {
  const rows: [unknown, string][] = [
    [null, 'null'],
    [true, 'true'],
    ['', '""'],
    [[], '[]'],
    [{}, '{}'],
    [-0, '0'],
    [1e21, '1e+21'],
    [5e-324, '5e-324'],
    [Number.MAX_VALUE, '1.7976931348623157e+308'],
    ['\u007f\u2028🐨', '"\u007f\u2028🐨"'],
    ['\b\t\f\u001f', String.raw`"\b\t\f\u001f"`],
    [{ b: [{ d: 1, c: 2 }], a: { z: 1, y: 2 } }, '{"a":{"y":2,"z":1},"b":[{"c":2,"d":1}]}'],
    [{ 10: 1, 9: 1, a: 1, A: 1 }, '{"10":1,"9":1,"A":1,"a":1}'],
    [JSON.parse('{"b":1,"__proto__":2}'), '{"__proto__":2,"b":1}'],
  ];
  for (const [value, expected] of rows) {
    assert.deepEqual(canonicalJson(deepFreeze(value)), { ok: true, value: expected });
  }
});

test('what JSON cannot hold is refused, with the field that holds it', () => {
  class Thing {
    a = 1;
  }
  const wrong = [
    undefined,
    () => 1,
    Symbol('a'),
    5n,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    new Date(0),
    new Map(),
    new Set(),
    new Uint8Array(1),
    /a/,
    new Thing(),
    Object('boxed'),
  ];
  const rows: [unknown, InputProblem][] = [
    ...wrong.map((value): [unknown, InputProblem] => [value, 'wrong-type']),
    ['a\ud800', 'bad-format'],
    ['\udc00\ud800', 'bad-format'],
  ];
  for (const [value, problem] of rows) {
    const label = String(value);
    assert.deepEqual(canonicalJson(value), refused(null, problem), label);
    assert.deepEqual(canonicalJson({ a: { b: [1, value] } }), refused('a.b[1]', problem), label);
    assert.deepEqual(canonicalJson([[value]]), refused('[0][0]', problem), label);
  }
  assert.deepEqual(canonicalJson(new Array(1)), refused('[0]', 'wrong-type'));
});

test('a key with half a character is refused, and not repeated', () => {
  const result = canonicalJson({ a: { 'b\ud800': 1 } });
  assert.ok(!result.ok);
  assert.equal(result.params.problem, 'bad-format');
  assert.ok(!(result.params.field ?? '').includes('\ud800'));
});

test('64 levels are accepted, and very deep input is refused without throwing', () => {
  const nested = (depth: number) => '['.repeat(depth) + ']'.repeat(depth);
  assert.deepEqual(canonicalJson(JSON.parse(nested(64))), { ok: true, value: nested(64) });
  // Whether the root counts as a level is not written down, so 65 is left out.
  for (const depth of [66, 100_000]) {
    const result = canonicalJson(JSON.parse(nested(depth)));
    assert.ok(!result.ok, String(depth));
    assert.equal(result.params.problem, 'too-large');
  }
});
