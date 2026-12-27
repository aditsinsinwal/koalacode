/**
 * KC-115. What `scripts/kc bench` makes of its figures (D-119). Pure: nothing is measured here.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { benchTable, isGood, judge, percentile } from './bench-report.ts';

const times = (count: number, ms: number): number[] => Array(count).fill(ms);
const run = { name: 'small codex PreToolUse', errors: 0, wanted: 40, targetMs: 150 };

test('percentiles use the nearest rank, and there is none without samples', () => {
  const samples = [100, 9, 30, 20]; // Neither sorted nor in the order of their text.
  assert.equal(percentile(samples, 50), 20);
  assert.equal(percentile(samples, 75), 30);
  assert.equal(percentile(samples, 76), 100);
  assert.deepEqual(samples, [100, 9, 30, 20]);
  // Of 40 samples, p95 is the 38th.
  assert.equal(percentile([...times(37, 1), 2, 3, 3], 95), 2);
  assert.equal(percentile([7], 95), 7);
  assert.equal(percentile([], 95), null);
});

test('p95 has to be under the target, and exactly the target is too slow', () => {
  const under = judge({ ...run, samples: [...times(38, 149.9), 900, 900] });
  assert.deepEqual([under.result, under.p50, under.p95], ['passed', 149.9, 149.9]);
  const exact = judge({ ...run, samples: [...times(37, 1), 150, 150, 150] });
  assert.deepEqual([exact.result, exact.p50, exact.p95], ['failed', 1, 150]);
  assert.match(exact.reason, /150/);
});

test('one error fails, although the other samples are fast and one is missing', () => {
  for (const count of [39, 40]) {
    const row = judge({ ...run, errors: 1, samples: times(count, 1) });
    assert.equal(row.result, 'failed');
    assert.match(row.reason, /\b1\b.*error/);
  }
  assert.equal(judge({ ...run, errors: 40, samples: [] }).result, 'failed');
});

test('too few samples are unknown, never passed and never 0', () => {
  for (const samples of [times(39, 1), times(39, 999), []]) {
    const row = judge({ ...run, samples });
    assert.equal(row.result, 'unknown');
    assert.match(row.reason, new RegExp(`\\b${samples.length}\\b.*\\b40\\b`));
  }
  const none = judge({ ...run, samples: [], wanted: 0 });
  assert.deepEqual([none.result, none.p50, none.p95], ['unknown', null, null]);
});

test('without a target any time is good, but an error or a missing sample is not', () => {
  const free = { ...run, targetMs: null };
  assert.equal(judge({ ...free, samples: times(40, 9999) }).result, 'passed');
  assert.equal(judge({ ...free, samples: times(40, 1), errors: 1 }).result, 'failed');
  assert.equal(judge({ ...free, samples: times(39, 1) }).result, 'unknown');
});

test('the bench is good only when it has rows and every one passed', () => {
  const passed = judge({ ...run, samples: times(40, 1) });
  const failed = judge({ ...run, samples: times(40, 150) });
  const unknown = judge({ ...run, samples: [] });
  assert.equal(isGood([passed, passed]), true);
  assert.equal(isGood([passed, failed]), false);
  assert.equal(isGood([unknown, passed]), false);
  assert.equal(isGood([]), false);
});

test('the table says loopback, where it ran, and why a row is not good', () => {
  const good = judge({ ...run, samples: times(40, 71) });
  const missing = judge({ ...run, name: 'full codex SessionStart', samples: [] });
  const text = benchTable([good, missing], { platform: 'plan9 mips', node: '22.99.1' });
  for (const part of ['loopback', 'plan9 mips', '22.99.1', missing.reason]) {
    assert.ok(text.includes(part), part);
  }
  const line = (name: string) => text.split('\n').find((each) => each.includes(name)) ?? '';
  assert.match(line(good.name), /\b71\b.*\b150\b.*\b40\b/); // p95, target, samples
  assert.match(line(missing.name), /unknown/);
});
