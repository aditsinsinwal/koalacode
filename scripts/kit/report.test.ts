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
    results: [passed],
    evidence: undefined,
    findings: ' ',
  });
  assert.equal(text.match(/^not_run: /gm)?.length, 2);
  assert.match(text, /Verifier:\*\* unknown/);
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
