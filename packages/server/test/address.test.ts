/** KC-111. Which names a server expects. The rest is in http-host.test.ts and http-limits.test.ts. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { expectedNames, isExpected } from '../src/address.ts';

const expects = (host: string, allowed: string[], name: string) =>
  isExpected(expectedNames(host, allowed), { host: `${name}:4000` });

test('the host it listens on is a name to expect, unless it is every address', () => {
  assert.equal(expects('192.0.2.1', [], '192.0.2.1'), true);
  assert.equal(expects('2001:db8::1', [], '[2001:db8::1]'), true);
  assert.equal(expects('room.example', [], 'Room.Example'), true);
  assert.equal(expects('192.0.2.1', [], '192.0.2.2'), false);
  for (const name of ['0.0.0.0', '[::]', '0', '']) {
    assert.equal(expects('0.0.0.0', ['room.example'], name), false, name);
    assert.equal(expects('::', ['room.example'], name), false, name);
  }
});

test('an allowed name counts however it is written, and one that is no name counts for nothing', () => {
  assert.equal(expects('::', ['2001:DB8:0::1'], '[2001:db8::1]'), true);
  assert.equal(expects('::', ['Bücher.example'], 'xn--bcher-kva.example'), true);
  assert.equal(expects('::', ['', 'a b', '*'], 'evil.example'), false);
});
