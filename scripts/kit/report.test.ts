/** KC-001. A report never turns a missing result into a pass. Pure: no I/O. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkTable, renderHandoff, renderRecord } from './report.ts';

const passed = { id: 'lint', status: 'passed', command: 'a | b', reason: 'exit code 0' } as const;

test('a record without evidence, findings or a verifier says so', () => {
  const text = renderRecord({
    task: 'KC-001',
    sha: 'abc',
    date: '2026-01-01',
    platform: 'test',
    verifier: undefined,
    checksRunAt: undefined,
    results: [passed],
    evidence: undefined,
    findings: ' ',
  });
  assert.equal(text.match(/^not_run: /gm)?.length, 2);
  assert.match(text, /Verifier:\*\* unknown/);
});

test('a record says whether its checks ran for it or came from an earlier run', () => {
  const input = {
    task: 'KC-001',
    sha: 'abc',
    date: '2026-01-02T10:00:00.000Z',
    platform: 'test',
    verifier: 'someone',
    results: [passed],
    evidence: 'e',
    findings: 'f',
  };
  assert.match(
    renderRecord({ ...input, checksRunAt: undefined }),
    /^- \*\*Checks run:\*\* for this record$/m,
  );
  assert.match(
    renderRecord({ ...input, checksRunAt: '2026-01-01T09:00:00.000Z' }),
    /^- \*\*Checks run:\*\* 2026-01-01T09:00:00\.000Z, by an earlier full `scripts\/kc verify` of this commit$/m,
  );
});

test('a handoff without results for this commit lists every check as not_run', () => {
  const text = renderHandoff({
    task: undefined,
    sha: 'abc',
    commits: [],
    files: [],
    results: undefined,
    checkIds: ['lint', 'unit'],
  });
  assert.equal(text.match(/\| not_run \|/g)?.length, 2);
  assert.doesNotMatch(text, /passed/);
});

test('a pipe in a command does not break the table', () => {
  assert.match(checkTable([passed]), /a \\\| b/);
});

test('the check table is written the way the formatter writes it', () => {
  const table = checkTable([
    passed,
    { id: 'no-credentials', status: 'failed', command: 'npm test', reason: '' },
    { id: 'unit', status: 'not_run', command: 'x', reason: 'one | two\nthree' },
  ]);
  assert.deepEqual(table.split('\n'), [
    '| Check          | Result  | Command    | Reason           |',
    '| -------------- | ------- | ---------- | ---------------- |',
    '| lint           | passed  | `a \\| b`   | exit code 0      |',
    '| no-credentials | failed  | `npm test` |                  |',
    '| unit           | not_run | `x`        | one \\| two three |',
  ]);
});

test('a check table without rows is formatted too', () => {
  assert.deepEqual(checkTable([]).split('\n'), [
    '| Check | Result | Command | Reason |',
    '| ----- | ------ | ------- | ------ |',
  ]);
});
