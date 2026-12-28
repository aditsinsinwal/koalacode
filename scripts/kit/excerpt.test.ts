/**
 * Issue #122. A failed command shows the tests that failed, or the start and the end of its
 * output, and nothing else. Pure, synthetic output only.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failureExcerpt, testSummary, topLevelPasses } from './excerpt.ts';

const TAP = `TAP version 13
# Subtest: adds
ok 1 - adds
  ---
  duration_ms: 1.3
  type: 'test'
  ...
# Subtest: subtracts
not ok 2 - subtracts
  ---
  duration_ms: 1.1
  type: 'test'
  location: '/work/sample.test.ts:4:1'
  failureType: 'testCodeFailure'
  error: |-
    Expected values to be strictly equal:

    1 !== 2

  code: 'ERR_ASSERTION'
  stack: |-
    TestContext.<anonymous> (file:///work/sample.test.ts:4:34)
    Test.runInAsyncScope (node:async_hooks:214:14)
    Test.run (node:internal/test_runner/test:1047:25)
    new Promise (<anonymous>)
  ...
# Subtest: group
    # Subtest: inner
    not ok 1 - inner
      ---
      duration_ms: 2.5
      type: 'test'
      location: '/work/sample.test.ts:6:3'
      failureType: 'testCodeFailure'
      error: 'boom'
      ...
    1..1
not ok 3 - group
  ---
  duration_ms: 2.8
  type: 'suite'
  location: '/work/sample.test.ts:5:1'
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  ...
# Subtest: later
ok 4 - later # SKIP
# Subtest: unfinished
not ok 5 - unfinished # TODO
  ---
  error: 'not written yet'
  ...
1..5
# tests 6
# suites 1
# pass 2
# fail 2
# cancelled 0
# skipped 1
# todo 1
# duration_ms 204.3
`;

test('failing tests are shown with their error and location, and nothing that passed', () => {
  assert.equal(
    failureExcerpt(TAP, { maxLines: 80 }),
    `not ok 2 - subtracts
  location: '/work/sample.test.ts:4:1'
  failureType: 'testCodeFailure'
  error: |-
    Expected values to be strictly equal:

    1 !== 2

  code: 'ERR_ASSERTION'
  stack: |-
    TestContext.<anonymous> (file:///work/sample.test.ts:4:34)
not ok 1 - inner
  location: '/work/sample.test.ts:6:3'
  failureType: 'testCodeFailure'
  error: 'boom'`,
  );
});

test('every failing test is named before any detail is cut', () => {
  const many = Array.from(
    { length: 6 },
    (_, n) => `not ok ${n + 1} - case ${n + 1}\n  ---\n  error: 'a'\n  code: 'b'\n  ...`,
  ).join('\n');
  const lines = failureExcerpt(many, { maxLines: 8 }).split('\n');
  assert.deepEqual(lines, [
    'not ok 1 - case 1',
    "  error: 'a'",
    "  code: 'b'",
    'not ok 2 - case 2',
    'not ok 3 - case 3',
    'not ok 4 - case 4',
    'not ok 5 - case 5',
    'not ok 6 - case 6',
  ]);
  assert.deepEqual(failureExcerpt(many, { maxLines: 2 }).split('\n'), [
    'not ok 1 - case 1',
    'not ok 2 - case 2',
    '(4 more failing tests)',
  ]);
});

test('a long error is cut and says how much is missing', () => {
  const error = Array.from({ length: 40 }, (_, n) => `    line ${n + 1}`).join('\n');
  const lines = failureExcerpt(`not ok 1 - long\n  ---\n  error: |-\n${error}\n  ...`, {
    maxLines: 80,
  }).split('\n');
  assert.equal(lines.length, 32);
  assert.equal(lines.at(-2), '    line 29');
  assert.equal(lines.at(-1), '  (11 more lines)');
});

test('output that names no failing test is cut to its end, without colour codes', () => {
  const esc = String.fromCharCode(27);
  const output = `${Array.from({ length: 10 }, (_, n) => `line ${n + 1}`).join('\n')}\n${esc}[31merror${esc}[0m at the end\n\n`;
  assert.equal(
    failureExcerpt(output, { maxLines: 3 }),
    '(8 lines left out)\nline 9\nline 10\nerror at the end',
  );
  assert.equal(failureExcerpt('one\ntwo\n', { maxLines: 3 }), 'one\ntwo');
});

test('output that names no failing test keeps its start as well as its end', () => {
  const trailer = Array.from({ length: 30 }, (_, n) => `trailer ${n + 1}`);
  assert.equal(
    failureExcerpt(['error: the cause, printed first', ...trailer].join('\n'), { maxLines: 8 }),
    [
      'error: the cause, printed first',
      'trailer 1',
      '(23 lines left out)',
      ...trailer.slice(-6),
    ].join('\n'),
  );
});

test('a long line is cut and says how much is missing', () => {
  const long = `start ${'x'.repeat(100_000)} end`;
  const cut = `start ${'x'.repeat(494)} (99510 more characters)`;
  assert.equal(failureExcerpt(`${long}\nshort\n`, { maxLines: 80 }), `${cut}\nshort`);
  assert.equal(
    failureExcerpt(`not ok 1 - ${long}\n  ---\n  error: 'boom'\n  ${long}\n  ...`, {
      maxLines: 80,
    }),
    `not ok 1 - start ${'x'.repeat(483)} (99521 more characters)\n  error: 'boom'\n  start ${'x'.repeat(492)} (99512 more characters)`,
  );
});

test('a test file that fails outside a test shows what it printed', () => {
  const output = `TAP version 13
# Subtest: fine
ok 1 - fine
  ---
  duration_ms: 1.5
  ...
# node:internal/modules/esm/resolve:275
#     throw new ERR_MODULE_NOT_FOUND(
#           ^
# Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/work/nope.ts' imported from /work/a.test.ts
#     at finalizeResolution (node:internal/modules/esm/resolve:275:11)
# Node.js v22.0.0
# Subtest: a.test.ts
not ok 2 - a.test.ts
  ---
  duration_ms: 252.6
  type: 'test'
  location: '/work/a.test.ts:1:1'
  failureType: 'testCodeFailure'
  exitCode: 1
  signal: ~
  error: 'test failed'
  code: 'ERR_TEST_FAILURE'
  ...
# printed by a test that passed
# Subtest: b
not ok 3 - b
  ---
  error: 'boom'
  ...
`;
  assert.equal(
    failureExcerpt(output, { maxLines: 80 }),
    `not ok 2 - a.test.ts
  location: '/work/a.test.ts:1:1'
  failureType: 'testCodeFailure'
  exitCode: 1
  signal: ~
  error: 'test failed'
  code: 'ERR_TEST_FAILURE'
  printed: |-
        throw new ERR_MODULE_NOT_FOUND(
              ^
    Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/work/nope.ts' imported from /work/a.test.ts
    Node.js v22.0.0
not ok 3 - b
  error: 'boom'`,
  );
});

test('link escape codes are removed, whichever way they end', () => {
  const esc = String.fromCharCode(27);
  const bell = String.fromCharCode(7);
  const withBell = `${esc}]8;;https://example.test/rule${bell}lint/rule${esc}]8;;${bell} failed`;
  const withEscape = `${esc}]8;;https://example.test/rule${esc}\\lint/rule${esc}]8;;${esc}\\ failed`;
  assert.equal(failureExcerpt(withBell, { maxLines: 3 }), 'lint/rule failed');
  assert.equal(failureExcerpt(withEscape, { maxLines: 3 }), 'lint/rule failed');
});

test('dropped lines are left out of the end of the output', () => {
  const output = 'killed a\nkilled b\nsurvived c\nkilled d\nkilled=3 survived=1\n';
  assert.equal(
    failureExcerpt(output, { maxLines: 80, drop: /^killed / }),
    'survived c\nkilled=3 survived=1',
  );
});

test('the totals are read from the end of a test run, and a missing total is no summary', () => {
  assert.deepEqual(testSummary(TAP), { tests: 6, pass: 2, fail: 2, skipped: 1 });
  assert.equal(testSummary('# tests 6\n# pass 6\n# fail 0\n'), undefined);
  assert.equal(testSummary('    # tests 6\n# pass 6\n# fail 0\n# skipped 0\n'), undefined);
});

test('tests that passed at the top level are listed, and no other', () => {
  const output = `TAP version 13
# Subtest: area/none.test.ts
ok 1 - area/none.test.ts
  ---
  duration_ms: 90.1
  type: 'test'
  ...
# Subtest: group
    # Subtest: inner.test.ts
    ok 1 - inner.test.ts
    1..1
ok 2 - group
not ok 3 - bad.test.ts
ok 4 - skipped.test.ts # SKIP
ok 5 - later.test.ts # TODO write it
1..5
`;
  assert.deepEqual(topLevelPasses(output), ['area/none.test.ts', 'group']);
});
