/** KC-111. KC-127. Which addresses are this computer, and which names a server expects. The rest is in http-host.test.ts and http-limits.test.ts. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { expectedNames, isExpected, isLoopback } from '../src/address.ts';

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

test('an address of this computer is known however it is written, and nothing else is one', () => {
  const own = [
    ...['127.0.0.1', '127.1.2.3', '127.255.255.255', 'localhost', 'LocalHost'],
    ...['::1', '0:0:0:0:0:0:0:1', '0000::0001', '::0.0.0.1'],
    ...['::ffff:127.0.0.1', '::FFFF:127.1.2.3', '::ffff:7f00:1', '0:0:0:0:0:ffff:7fff:ffff'],
  ];
  for (const address of own) assert.equal(isLoopback(address), true, address);
  const others = [
    ...['126.255.255.255', '128.0.0.1', '192.0.2.1', '0.0.0.0', '::', '::2', '2001:db8::1'],
    ...['::ffff:192.0.2.1', '::ffff:7eff:ffff', '::ffff:8000:1', '::7f00:1'],
    // With a zone, also when the address before it is this computer's.
    ...['::1%lo0', '::ffff:127.0.0.1%lo0', 'fe80::1%lo0', '127.0.0.1%lo0'],
    ...['127.0.0.1.evil.example', 'localhost.evil.example', '127.0.0.999', '127.0.0.1:80'],
    ...['', ' 127.0.0.1', '127.0.0.1\n', '::1::', 'wombat'],
  ];
  for (const address of others) assert.equal(isLoopback(address), false, JSON.stringify(address));
});
