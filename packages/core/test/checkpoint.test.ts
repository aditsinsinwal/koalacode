/** KC-120. Checkpoints: the text that is signed, the signature, and a log that starts after a prune (D-121, 4). */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';

import {
  type Checkpoint,
  checkpointText,
  type RoomEvent,
  sealEvent,
  type UnsealedEvent,
  verifyChain,
  verifyCheckpoint,
  verifyLog,
} from '../src/index.ts';
import { deepFreeze, refused } from './helpers.ts';

type Unsigned = Omit<Checkpoint, 'signature'>;

const unsigned: Unsigned = {
  id: 'k_1',
  cutEventId: 'e_2',
  cutHash: 'sha256:acc3b7317e755f16f5bfdfad20c9f833fb46e20f872d8060eec9ebe06f0964ae',
  eventsDeleted: 2,
  retention: { events: { keep: 'days', days: 30 }, content: { keep: 'until-deleted' } },
  ts: '2027-04-04T09:00:00.000Z',
};

/**
 * Not computed by koalacode. Python 3 wrote the text, as for the events in event-log.test.ts, and OpenSSL
 * signed it with a key that was then deleted.
 */
const VECTOR = {
  text:
    'koalacode-checkpoint-1\n' +
    '{"cutEventId":"e_2","cutHash":"sha256:acc3b7317e755f16f5bfdfad20c9f833fb46e20f872d8060eec9ebe06f0964ae",' +
    '"eventsDeleted":2,"id":"k_1","retention":{"content":{"keep":"until-deleted"},' +
    '"events":{"days":30,"keep":"days"}},"ts":"2027-04-04T09:00:00.000Z"}',
  publicKey: 'rtQ1C0kCqG-dS_4e2O8M8aliV3W7ZqZkhXy6hfJ5Y7I',
  signature:
    '9ozArA07wgROcXR3EjJX7-sGSP042FhjaF2bOMEtUfetOu0qTE1Bd3WwSl-PoVi-ljsBRx_QECPtmKXpw6F8DA',
};
const signed: Checkpoint = { ...unsigned, signature: VECTOR.signature };

/** A key of its own for each run. */
function newKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signText = (text: string) =>
    sign(null, Buffer.from(text), privateKey).toString('base64url');
  return {
    publicKey: publicKey.export({ format: 'jwk' }).x ?? assert.fail('no public key'),
    signText,
    seal: (checkpoint: Unsigned): Checkpoint => {
      const text = checkpointText(checkpoint);
      assert.ok(text.ok);
      return { ...checkpoint, signature: signText(text.value) };
    },
  };
}
const room = newKey();
const other = newKey();

// The text and the signature.

test('the text to sign is a line that names the format, and the canonical JSON', () => {
  assert.deepEqual(checkpointText(deepFreeze(unsigned)), { ok: true, value: VECTOR.text });
  const reversed = Object.fromEntries(Object.entries(unsigned).reverse()) as unknown as Unsigned;
  assert.deepEqual(checkpointText(reversed), { ok: true, value: VECTOR.text });
});

test('a checkpoint that JSON cannot hold has no text', () => {
  assert.deepEqual(
    checkpointText({ ...unsigned, eventsDeleted: Number.NaN }),
    refused('eventsDeleted', 'wrong-type'),
  );
  assert.deepEqual(checkpointText({ ...unsigned, id: '\ud800' }), refused('id', 'bad-format'));
});

test('a signature that another program made is accepted', () => {
  assert.equal(verifyCheckpoint(deepFreeze(signed), VECTOR.publicKey), true);
});

const CHANGES: Record<string, object> = {
  'another id': { id: 'k_2' },
  'another event': { cutEventId: 'e_3' },
  'another hash': { cutHash: `sha256:${'a'.repeat(64)}` },
  'another count': { eventsDeleted: 3 },
  'other days': { retention: { ...unsigned.retention, events: { keep: 'days', days: 31 } } },
  'another time': { ts: '2027-04-04T09:00:00.001Z' },
  'one more field': { note: 'x' },
  'a field less': { eventsDeleted: undefined },
};
for (const [name, over] of Object.entries(CHANGES)) {
  test(`a checkpoint with ${name} than was signed is not valid`, () => {
    assert.equal(verifyCheckpoint({ ...signed, ...over } as Checkpoint, VECTOR.publicKey), false);
  });
}

test('a signature without the line that names the format is not valid', () => {
  const [, json = ''] = VECTOR.text.split('\n');
  for (const text of [json, `koalacode-checkpoint-2\n${json}`, `koalacode-event-1\n${json}`]) {
    const checkpoint = { ...unsigned, signature: room.signText(text) };
    assert.equal(verifyCheckpoint(checkpoint, room.publicKey), false, text);
  }
  const right = { ...unsigned, signature: room.signText(VECTOR.text) };
  assert.equal(verifyCheckpoint(right, room.publicKey), true);
});

/** What may be in the place of a key or a signature in a file. */
const JUNK: unknown[] = ['', 'x', 'a'.repeat(42), 'a'.repeat(44), '*'.repeat(43), 'é'.repeat(43)];
JUNK.push(
  undefined,
  null,
  5,
  {},
  [],
  Symbol('x'),
  { toString: 5 },
  'a'.repeat(86),
  'x'.repeat(5000),
);

test('a key that is wrong or is none makes a checkpoint not valid, and nothing is thrown', () => {
  for (const key of [other.publicKey, ...JUNK]) {
    assert.equal(verifyCheckpoint(signed, key as string), false);
  }
});

test('a signature that is wrong or is none is not valid, and nothing is thrown', () => {
  for (const signature of [other.seal(unsigned).signature, ...JUNK]) {
    const checkpoint = { ...unsigned, signature: signature as string };
    assert.equal(verifyCheckpoint(checkpoint, VECTOR.publicKey), false);
  }
});

function unreadable(): unknown[] {
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  const throwing = {
    ...signed,
    get id(): string {
      throw new Error('unreadable');
    },
  };
  return [undefined, null, 5, 'text', [], {}, revoked.proxy, throwing];
}

test('something that is no checkpoint is not valid, and nothing is thrown', () => {
  for (const checkpoint of unreadable()) {
    assert.equal(verifyCheckpoint(checkpoint as Checkpoint, VECTOR.publicKey), false);
  }
});

// The checkpoints and the events together.

const LOG: RoomEvent[] = [];
for (let index = 0; index < 9; index += 1) {
  const event: UnsealedEvent<'turn.ended'> = {
    ...{ event_id: `e_${index}`, actor_id: 'agent:codex:s_1', on_behalf_of: 'human:m_sam' },
    ...{ causation_id: null, correlation_id: 'unknown', client: 'codex', model: 'unknown' },
    ...{ channel: 'shared', ts: '2027-03-04T09:00:00.000Z', kind: 'turn.ended', data: {} },
  };
  const sealed = sealEvent(event, LOG.at(-1)?.hash ?? null);
  assert.ok(sealed.ok);
  LOG.push(sealed.value);
}
const hashAt = (index: number): string => LOG[index]?.hash ?? assert.fail();

/** The checkpoint after which `LOG` goes on with event `index`. Each is an hour after the last. */
const cut = (id: number, index: number, over: Partial<Unsigned> = {}, key = room): Checkpoint =>
  key.seal({
    ...unsigned,
    ...{ id: `k_${id}`, cutEventId: `e_${index - 1}`, cutHash: hashAt(index - 1) },
    ts: `2027-04-04T0${id}:00:00.000Z`,
    ...over,
  });
const { publicKey } = room;
const CUTS = [cut(1, 2), cut(2, 5), cut(3, 6)];
const whole = { events: LOG.slice(6), checkpoints: CUTS, publicKey };

const good = (events: number) => ({ ok: true, value: { events, lastHash: hashAt(8) } });
const invalidAt = (index: number) => ({ ok: false, code: 'checkpointInvalid', index });

test('a log that was never pruned is checked from its first event', () => {
  for (const key of [null, publicKey]) {
    assert.deepEqual(verifyLog({ events: LOG, checkpoints: [], publicKey: key }), good(9));
    const later = { events: LOG.slice(1), checkpoints: [], publicKey: key };
    assert.deepEqual(verifyLog(later), verifyChain(LOG.slice(1), null));
    assert.equal(verifyLog(later).ok, false);
  }
  assert.deepEqual(verifyLog({ events: [], checkpoints: [], publicKey: null }), {
    ok: true,
    value: { events: 0, lastHash: null },
  });
});

test('a pruned log checks out after one checkpoint, after several, and without any event', () => {
  const one = { events: LOG.slice(2), checkpoints: CUTS.slice(0, 1), publicKey };
  assert.deepEqual(verifyLog(deepFreeze(one)), good(7));
  assert.deepEqual(verifyLog(deepFreeze(whole)), good(3));
  assert.deepEqual(verifyLog({ events: [], checkpoints: [cut(1, 9)], publicKey }), good(0));
});

test('a missing newest checkpoint is noticed', () => {
  const log = { ...whole, checkpoints: CUTS.slice(0, 2) };
  assert.deepEqual(verifyLog(log), verifyChain(whole.events, hashAt(4)));
  assert.equal(verifyLog(log).ok, false);
});

test('a changed, missing or moved event is noticed, with its place', () => {
  const [a = assert.fail(), b = assert.fail(), c = assert.fail()] = whole.events;
  const lists: RoomEvent[][] = [
    [a, { ...b, model: 'other' }, c],
    [a, c],
    [b, c],
    [b, a, c],
  ];
  for (const events of lists) {
    const answer = verifyLog({ ...whole, events });
    assert.deepEqual(answer, verifyChain(events, hashAt(5)));
    assert.equal(answer.ok, false);
  }
});

test('the first checkpoint that is not signed well is named', () => {
  const [first = assert.fail(), second = assert.fail(), third = assert.fail()] = CUTS;
  const bad = (checkpoint: Checkpoint) => ({ ...checkpoint, eventsDeleted: 99 });
  const lists: [checkpoints: Checkpoint[], index: number][] = [
    [[bad(first), second, third], 0],
    [[first, bad(second), third], 1],
    [[first, second, bad(third)], 2],
    [[first, bad(second), bad(third)], 1],
    [[first, cut(2, 5, {}, other), third], 1],
  ];
  for (const [checkpoints, index] of lists) {
    assert.deepEqual(verifyLog({ ...whole, checkpoints }), invalidAt(index));
  }
});

test('with another key or none, the first checkpoint is not valid', () => {
  for (const key of [null, other.publicKey, 'x']) {
    assert.deepEqual(verifyLog({ ...whole, publicKey: key }), invalidAt(0));
  }
});

test('checkpoints have to be in the order of their times', () => {
  const [first = assert.fail(), second = assert.fail(), third = assert.fail()] = CUTS;
  assert.deepEqual(verifyLog({ ...whole, checkpoints: [second, first, third] }), invalidAt(1));
  assert.deepEqual(verifyLog({ ...whole, checkpoints: [first, third, second] }), invalidAt(2));
});

test('several checkpoints can have the same time, because one prune can make several', () => {
  const { ts } = unsigned;
  const checkpoints = [cut(1, 2, { ts }), cut(2, 5, { ts }), cut(3, 6, { ts })];
  assert.deepEqual(verifyLog({ ...whole, checkpoints }), good(3));
});

test('a log with something else in it is refused, and nothing is thrown', () => {
  for (const junk of unreadable()) {
    const checkpoints = [CUTS[0], junk, CUTS[2]] as Checkpoint[];
    assert.deepEqual(verifyLog({ ...whole, checkpoints }), invalidAt(1));
    assert.equal(verifyLog({ ...whole, events: [junk] as RoomEvent[] }).ok, false);
  }
  type Log = Parameters<typeof verifyLog>[0];
  for (const junk of [undefined, null, 5, 'text', {}]) {
    assert.equal(verifyLog(junk as unknown as Log).ok, false);
    assert.equal(verifyLog({ ...whole, events: junk } as unknown as Log).ok, false);
    assert.equal(verifyLog({ ...whole, checkpoints: junk } as unknown as Log).ok, false);
  }
});
