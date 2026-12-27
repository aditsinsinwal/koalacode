/** KC-111. The table of counts: which key it forgets when it is full. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Limits } from '../src/limits.ts';

/** 2 at once, then one a second, for 3 keys. */
const small = () => new Limits({ burst: 2, every: 1000, most: 3 });

/** Uses up a key's whole allowance. */
function exhaust(limits: Limits, key: string, now: number): void {
  assert.deepEqual([limits.take(key, now), limits.take(key, now)], [0, 0], key);
  assert.equal(limits.take(key, now), 1, key);
}

test('a full table first forgets a key that is back at its full allowance', () => {
  const limits = small();
  // `a` was used first and is back at 2000. `b` is back at 1000.
  exhaust(limits, 'a', 0);
  assert.equal(limits.take('b', 0), 0);
  exhaust(limits, 'c', 0);
  assert.equal(limits.take('d', 1000), 0);
  for (const key of ['a', 'c']) {
    assert.equal(limits.take(key, 1000), 0);
    assert.equal(limits.take(key, 1000), 1, `${key} was kept`);
  }
});

test('otherwise it forgets the key that was used longest ago', () => {
  const limits = small();
  for (const key of ['a', 'b', 'c']) exhaust(limits, key, 0);
  // A refused request is a use too, so nobody is forgotten by going on.
  assert.equal(limits.take('a', 1), 1);
  assert.equal(limits.take('d', 1), 0);
  assert.equal(limits.take('a', 1), 1, 'a was kept');
  assert.equal(limits.take('c', 1), 1, 'c was kept');
  assert.equal(limits.take('b', 1), 0, 'b was forgotten');
});

test('a key that is already there takes nothing from the others', () => {
  const limits = small();
  for (const key of ['a', 'b', 'c']) exhaust(limits, key, 0);
  for (const key of ['a', 'b', 'c', 'a', 'b', 'c']) assert.equal(limits.take(key, 1), 1, key);
});
