/** KC-101. Events are redacted, then sealed into a chain that shows every later change. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type RoomEvent, sealEvent, type UnsealedEvent, verifyChain } from '../src/index.ts';
import { deepFreeze, refused, roomToken } from './helpers.ts';

const created: UnsealedEvent<'room.created'> = {
  event_id: 'e_1',
  actor_id: 'human:m_ana',
  on_behalf_of: 'human:m_ana',
  causation_id: null,
  correlation_id: 'c_1',
  client: 'cli',
  model: 'unknown',
  channel: 'shared',
  ts: '2027-03-04T09:00:00.000Z',
  kind: 'room.created',
  data: { roomId: 'r_1' },
};
const granted: UnsealedEvent<'lease.granted'> = {
  event_id: 'e_2',
  actor_id: 'agent:codex:s_1',
  on_behalf_of: 'human:m_sam',
  causation_id: 'e_1',
  correlation_id: 'unknown',
  client: 'codex',
  model: 'unknown',
  channel: 'private',
  ts: '2027-03-04T09:01:00.000Z',
  kind: 'lease.granted',
  data: {
    leaseId: 'l_1',
    globs: ['src/ü/**', 'docs/🐨.md'],
    fence: 7,
    expiresAt: '2027-03-04T10:01:00.000Z',
  },
};

/**
 * Not computed by koalacode. Python 3: hashlib.sha256 over 'koalacode-event-1\n' and
 * json.dumps(event, sort_keys=True, separators=(',', ':'), ensure_ascii=False), as UTF-8.
 */
const VECTORS = [
  'sha256:2b8dde325c1ee3818eff74ffa95dd0b738162b27995268699771c56276c85d8e',
  'sha256:acc3b7317e755f16f5bfdfad20c9f833fb46e20f872d8060eec9ebe06f0964ae',
] as const;

function seal(event: UnsealedEvent, prevHash: string | null): RoomEvent {
  const result = sealEvent(event, prevHash);
  assert.ok(result.ok);
  return result.value;
}

function chain(length: number, startHash: string | null = null): RoomEvent[] {
  const events: RoomEvent[] = [];
  let last = startHash;
  for (let index = 0; index < length; index += 1) {
    const event = seal({ ...granted, event_id: `e_${index}` }, last);
    events.push(event);
    last = event.hash;
  }
  return events;
}

const broken = (index: number, eventId: string, problem: 'prev-hash' | 'hash') => ({
  ok: false,
  code: 'chainBroken',
  index,
  eventId,
  problem,
});

test('sealing gives the hashes that the contract describes', () => {
  assert.deepEqual(sealEvent(deepFreeze(created), null), {
    ok: true,
    value: { ...created, prev_hash: null, hash: VECTORS[0] },
  });
  assert.deepEqual(sealEvent(deepFreeze(granted), VECTORS[0]), {
    ok: true,
    value: { ...granted, prev_hash: VECTORS[0], hash: VECTORS[1] },
  });
});

test('the order of the fields does not change the hash', () => {
  const reversed = Object.fromEntries(Object.entries(created).reverse()) as typeof created;
  assert.equal(seal(reversed, null).hash, VECTORS[0]);
});

test('secrets are removed before the hash is made', () => {
  const withGlob = (glob: string) => ({
    ...granted,
    data: { ...granted.data, globs: [glob] },
  });
  const event = seal(withGlob(`docs/${roomToken()}`), null);
  assert.deepEqual(event, seal(withGlob('docs/[redacted]'), null));
  assert.ok(!JSON.stringify(event).includes(roomToken()));
  assert.equal(verifyChain([event], null).ok, true);
});

test('KC-123: the model field is redacted before sealing', () => {
  const event = seal({ ...granted, model: roomToken() }, null);
  assert.equal(event.model, '[redacted]');
  assert.deepEqual(event, seal({ ...granted, model: '[redacted]' }, null));
});

test('a previous hash that is not a hash is refused', () => {
  const [good] = VECTORS;
  const bad = [
    '',
    good.slice(0, -1),
    `${good}0`,
    `${good}\n`,
    good.slice(7),
    `hmac-${good}`,
    `sha256:${'A'.repeat(64)}`,
  ];
  for (const hash of bad) {
    assert.deepEqual(sealEvent(created, hash), refused('prev_hash', 'bad-format'), hash);
  }
  for (const hash of [undefined, 5, {}, Symbol('hash'), [good]]) {
    assert.deepEqual(sealEvent(created, hash as never), refused('prev_hash', 'bad-format'));
  }
});

test('an event that JSON cannot hold is refused, not thrown', () => {
  const counted = { ...granted, data: { ...granted.data, fence: Number.NaN } };
  assert.deepEqual(sealEvent(counted, null), refused('data.fence', 'wrong-type'));
  const halved = { ...granted, data: { ...granted.data, globs: ['a', '\ud800'] } };
  assert.deepEqual(sealEvent(halved, null), refused('data.globs[1]', 'bad-format'));
});

test('only an object can be sealed', () => {
  for (const event of [null, undefined, 5, 'text', true, [], [created]]) {
    assert.deepEqual(sealEvent(event as unknown as UnsealedEvent, null), {
      ok: false,
      code: 'invalidInput',
      params: { field: null, problem: 'wrong-type' },
    });
  }
});

test('a log entry that cannot be read breaks the chain, and is not thrown', () => {
  const [first] = chain(1) as [RoomEvent];
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  const throwing = {
    get event_id() {
      throw new Error('unreadable');
    },
  };
  for (const entry of [revoked.proxy, throwing, null, undefined, 5]) {
    const result = verifyChain([first, entry as RoomEvent], null);
    assert.deepEqual(result, {
      ok: false,
      code: 'chainBroken',
      index: 1,
      eventId: null,
      problem: 'prev-hash',
    });
  }
});

test('a whole chain checks out, and so does one that starts after a prune', () => {
  const events = deepFreeze(chain(5));
  const lastHash = events[4]?.hash;
  assert.deepEqual(verifyChain(events, null), { ok: true, value: { events: 5, lastHash } });
  const cutHash = events[1]?.hash ?? null;
  assert.deepEqual(verifyChain(events.slice(2), cutHash), {
    ok: true,
    value: { events: 3, lastHash },
  });
  for (const start of [null, VECTORS[0]]) {
    assert.deepEqual(verifyChain([], start), { ok: true, value: { events: 0, lastHash: start } });
  }
});

test('every change to the log is found where it was made', () => {
  const events = chain(5);
  const [e0, e1, e2, e3, e4] = events as [RoomEvent, RoomEvent, RoomEvent, RoomEvent, RoomEvent];
  const edited = { ...e2, actor_id: 'human:m_ana' } as const;
  const { hash: _hash, prev_hash: _prevHash, ...unsealed } = edited;
  const forged = seal(unsealed, e1.hash);
  const extra = seal({ ...granted, event_id: 'e_x' }, e1.hash);
  const rows: [string, unknown[], string | null, ReturnType<typeof broken>][] = [
    ['edited', [e0, e1, edited, e3, e4], null, broken(2, 'e_2', 'hash')],
    ['edited and hashed again', [e0, e1, forged, e3, e4], null, broken(3, 'e_3', 'prev-hash')],
    ['wrong hash', [e0, { ...e1, hash: VECTORS[0] }, e2], null, broken(1, 'e_1', 'hash')],
    ['unknown field', [e0, { ...e1, note: 'a' }, e2], null, broken(1, 'e_1', 'hash')],
    ['removed', [e0, e1, e3, e4], null, broken(2, 'e_3', 'prev-hash')],
    ['first removed', [e1, e2], null, broken(0, 'e_1', 'prev-hash')],
    ['swapped', [e0, e2, e1, e3], null, broken(1, 'e_2', 'prev-hash')],
    ['inserted', [e0, e1, extra, e2], null, broken(3, 'e_2', 'prev-hash')],
    ['repeated', [e0, e0], null, broken(1, 'e_0', 'prev-hash')],
    ['wrong start', [e0, e1], VECTORS[0], broken(0, 'e_0', 'prev-hash')],
    ['both wrong', [e0, { ...edited, prev_hash: null }], null, broken(1, 'e_2', 'prev-hash')],
    ['not JSON', [{ ...e0, model: '\ud800' }], null, broken(0, 'e_0', 'hash')],
  ];
  for (const [label, log, start, expected] of rows) {
    assert.deepEqual(verifyChain(log as RoomEvent[], start), expected, label);
  }
});

test('a field added by a later version is part of the hash', () => {
  const later = seal({ ...created, added: 'a' } as UnsealedEvent, null);
  assert.notEqual(later.hash, VECTORS[0]);
  assert.equal(verifyChain([later], null).ok, true);
  const { added: _added, ...without } = later as RoomEvent & { added: string };
  assert.deepEqual(verifyChain([without], null), broken(0, 'e_1', 'hash'));
});

test('something that is not a list of events is a broken chain, and is not thrown', () => {
  const fail = (): never => {
    throw new Error('unreadable');
  };
  const revoked = Proxy.revocable([], {});
  revoked.revoke();
  const rows: [string, unknown][] = [
    ['null', null],
    ['undefined', undefined],
    ['an object', {}],
    ['an object like a list', { length: 0 }],
    ['an object with entries', { length: 0, entries: () => [] }],
    ['a set', new Set()],
    ['a map', new Map()],
    ['a string', 'text'],
    ['an empty string', ''],
    ['a number', 5],
    ['a function', () => []],
    ['one event', chain(1)[0]],
    ['a proxy that throws', new Proxy([], { get: fail })],
    ['an object proxy that throws', new Proxy({}, { get: fail, getPrototypeOf: fail })],
    ['a revoked proxy', revoked.proxy],
  ];
  for (const [label, events] of rows) {
    for (const start of [null, VECTORS[0]]) {
      assert.deepEqual(
        verifyChain(events as RoomEvent[], start),
        { ok: false, code: 'chainBroken', index: 0, eventId: null, problem: 'hash' },
        label,
      );
    }
  }
});
