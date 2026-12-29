/**
 * KC-115. What `scripts/kc bench` makes of its figures (D-119). Pure: nothing is measured here.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  benchTable,
  isGood,
  isTooSlow,
  judge,
  lastRound,
  missedNote,
  percentile,
  succeedsOn,
} from './bench-report.ts';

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

test('only a hook that is too slow is measured again', () => {
  const slow = judge({ ...run, samples: times(40, 150) });
  assert.equal(isTooSlow(slow), true);
  for (const other of [
    judge({ ...run, samples: times(40, 149) }),
    judge({ ...run, samples: times(40, 999), errors: 1 }),
    judge({ ...run, samples: times(39, 999) }),
    judge({ ...run, samples: times(40, 999), targetMs: null }),
  ]) {
    assert.equal(isTooSlow(other), false, other.reason);
  }
});

test('the last round counts, and the table still shows the ones that missed', () => {
  const round = (ms: number, errors = 0) => judge({ ...run, errors, samples: times(40, ms) });
  assert.deepEqual(lastRound([round(149)]), round(149));
  const better = lastRound([round(162.1), round(120)]);
  assert.deepEqual([better.result, better.p95], ['passed', 120]);
  assert.match(better.reason, /162\.1$/);
  const slow = lastRound([round(170), round(160), round(155)]);
  assert.deepEqual([slow.result, slow.p95], ['failed', 155]);
  assert.match(slow.reason, /not under 150 ms\. .*170\.0, 160\.0$/);
  assert.equal(lastRound([round(170), round(1, 1)]).result, 'failed');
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

test('on macOS only a missed target is let through, and it is said', () => {
  const passed = judge({ ...run, samples: times(40, 1) });
  const slow = judge({ ...run, samples: times(40, 150) });
  const error = judge({ ...run, samples: times(40, 999), errors: 1 });
  const missing = judge({ ...run, samples: times(39, 1) });
  assert.equal(succeedsOn('darwin', [passed, slow]), true);
  assert.equal(succeedsOn('darwin', [slow]), true);
  assert.equal(succeedsOn('linux', [passed, slow]), false);
  assert.match(missedNote('darwin', [passed, slow]), /target was missed/);
  assert.equal(missedNote('linux', [passed, slow]), '');
  for (const platform of ['darwin', 'linux']) {
    assert.equal(succeedsOn(platform, [passed]), true);
    assert.equal(missedNote(platform, [passed]), '');
    for (const rows of [[passed, slow, error], [passed, slow, missing], []]) {
      assert.equal(succeedsOn(platform, rows), false);
      assert.equal(missedNote(platform, rows), '');
    }
  }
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
