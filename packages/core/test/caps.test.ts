/** KC-107. Usage caps: what counts, for whom, on which day, and when a cap refuses (D-108). */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type CapName, capsResetAt, checkCap, type Usage, usageToday } from '../src/caps.ts';
import * as core from '../src/index.ts';
import {
  describeFailure,
  type Envelope,
  type ErrorCode,
  type Failure,
  type HumanPrincipal,
  LIMITS,
  type RoomEvent,
  type UsageCaps,
} from '../src/index.ts';
import { deepFreeze, refused } from './helpers.ts';

const SAM: HumanPrincipal = 'human:m_sam';
const ANA: HumanPrincipal = 'human:m_ana';
const NOW = '2027-03-04T12:00:00.000Z';
const RESET = '2027-03-05T00:00:00.000Z';
const CAP_NAMES: CapName[] = ['toolCallsPerDay', 'approvalsPerDay'];
const NO_CAPS: UsageCaps = { toolCallsPerDay: null, approvalsPerDay: null };

const BAD_TIMES = [
  '',
  'now',
  '2027-03-04',
  '2027-03-04T12:00:00Z',
  '2027-03-04T12:00:00.00Z',
  '2027-03-04T12:00:00.0000Z',
  '2027-03-04T12:00:00.000',
  '2027-03-04T12:00:00.000z',
  '2027-03-04 12:00:00.000Z',
  '2027-03-04T12:00:00.000+00:00',
  '2027-03-04T14:00:00.000+02:00',
  ' 2027-03-04T12:00:00.000Z',
  '2027-03-04T12:00:00.000Z\n',
  '+002027-03-04T12:00:00.000Z',
  '2027-00-04T12:00:00.000Z',
  '2027-13-04T12:00:00.000Z',
  '2027-03-00T12:00:00.000Z',
  '2027-02-29T12:00:00.000Z',
  '2100-02-29T12:00:00.000Z',
  '2027-04-31T12:00:00.000Z',
  '2027-03-04T24:00:00.000Z',
  '2027-03-04T12:60:00.000Z',
  '2027-03-04T23:59:60.000Z',
];

/** Not text at all, as a caller without types could pass it. The last two can't be turned into text. */
const NOT_TEXT: [name: string, value: unknown][] = [
  ['undefined', undefined],
  ['null', null],
  ['a number', Date.UTC(2027, 2, 4, 12)],
  ['an object', {}],
  ['a date', new Date(NOW)],
  ['an array', [NOW]],
  ['an object without a prototype', Object.create(null)],
  ['an object with a broken toString', { toString: null, valueOf: null }],
];

/** Neither a count nor a limit. */
const NOT_COUNTS: [name: string, value: unknown][] = [
  ['undefined', undefined],
  ['NaN', Number.NaN],
  ['-1', -1],
  ['1.5', 1.5],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['past the safe integers', Number.MAX_SAFE_INTEGER + 1],
  ["'3'", '3'],
  ["''", ''],
  ['true', true],
  ['a bigint', 3n],
  ['an array', [3]],
  ['an object', {}],
];

/** The last day of a period, and the day after it. */
const DAY_ENDS = [
  ['2027-03-04', '2027-03-05'],
  ['2027-01-31', '2027-02-01'],
  ['2027-04-30', '2027-05-01'],
  ['2027-12-31', '2028-01-01'],
  ['2027-02-28', '2027-03-01'],
  ['2028-02-28', '2028-02-29'],
  ['2028-02-29', '2028-03-01'],
  ['2100-02-28', '2100-03-01'],
] as const;

let events = 0;
function envelope(ts: string, over: Partial<Envelope>): Envelope {
  events += 1;
  return {
    event_id: `e_${events}`,
    actor_id: 'agent:claude-code:s_1',
    on_behalf_of: SAM,
    causation_id: null,
    correlation_id: 'c_1',
    client: 'claude-code',
    model: 'unknown',
    channel: 'shared',
    ts,
    prev_hash: null,
    hash: 'sha256:invented',
    ...over,
  };
}

function asked(
  callId: string,
  ts = NOW,
  code: ErrorCode | null = null,
  over: Partial<Envelope> = {},
): RoomEvent<'tool.decided'> {
  return {
    ...envelope(ts, over),
    kind: 'tool.decided',
    data: {
      callId,
      callHash: `hmac-sha256:${'a'.repeat(64)}`,
      toolName: 'Edit',
      action: 'write',
      paths: ['src/tides.ts'],
      outsideRepo: false,
      destructive: null,
      decision: code === null ? 'allow' : 'deny',
      code,
      leaseIds: [],
      approvalId: null,
    },
  };
}

function requested(
  approvalId: string,
  ts = NOW,
  over: Partial<Envelope> = {},
): RoomEvent<'approval.requested'> {
  return {
    ...envelope(ts, over),
    kind: 'approval.requested',
    data: {
      approvalId,
      subject: { actionClass: 'protected-path', paths: ['.github/tides.yml'] },
      expiresAt: '2027-03-09T12:00:00.000Z',
    },
  };
}

function usage(log: readonly RoomEvent[], now = NOW, person = SAM): Usage {
  const result = usageToday(log, person, now);
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
}

/** Tool calls and approvals counted, without the reset time. */
function counts(log: readonly RoomEvent[], now = NOW, person = SAM): [number, number] {
  const { toolCallsToday, approvalsToday } = usage(log, now, person);
  return [toolCallsToday, approvalsToday];
}

const capped = (cap: CapName, limit: number | null): UsageCaps => ({ ...NO_CAPS, [cap]: limit });
const reached = (cap: CapName, limit: number, resetsAt = RESET) => ({
  ok: false,
  code: 'capReached',
  params: { cap, limit, resetsAt },
});

function assertDescribed(result: { ok: true } | ({ ok: false } & Failure)): void {
  assert.ok(!result.ok);
  const { message, next } = describeFailure(result);
  assert.ok(message.trim().length > 0);
  assert.ok(next.trim().length > 0);
}

test('the package exports the three functions', () => {
  assert.equal(core.capsResetAt, capsResetAt);
  assert.equal(core.checkCap, checkCap);
  assert.equal(core.usageToday, usageToday);
});

// The reset time

test('caps reset at the next 00:00 UTC, to the millisecond', () => {
  for (const [day, next] of DAY_ENDS) {
    for (const time of ['00:00:00.000', '00:00:00.001', '12:00:00.000', '23:59:59.999']) {
      const now = `${day}T${time}Z`;
      assert.deepEqual(capsResetAt(now), { ok: true, value: `${next}T00:00:00.000Z` }, now);
    }
  }
});

test('the day is the UTC day, whatever the time zone of the machine', () => {
  const before = process.env['TZ'];
  try {
    for (const zone of ['Pacific/Kiritimati', 'America/New_York', 'UTC']) {
      process.env['TZ'] = zone;
      for (const now of ['2027-03-14T00:00:00.000Z', '2027-03-14T23:59:59.999Z']) {
        const resetsAt = '2027-03-15T00:00:00.000Z';
        assert.deepEqual(capsResetAt(now), { ok: true, value: resetsAt }, zone);
        const log = [
          asked('call_1', '2027-03-13T23:59:59.999Z'),
          asked('call_2', '2027-03-14T00:00:00.000Z'),
          asked('call_3', '2027-03-14T23:59:59.999Z'),
          asked('call_4', '2027-03-15T00:00:00.000Z'),
        ];
        assert.deepEqual(usage(log, now), { toolCallsToday: 2, approvalsToday: 0, resetsAt }, zone);
      }
    }
  } finally {
    if (before === undefined) delete process.env['TZ'];
    else process.env['TZ'] = before;
  }
});

test('a time that is not an exact, real UTC timestamp is refused before anything else', () => {
  const expected = refused('now', 'bad-format');
  for (const now of BAD_TIMES) {
    const label = JSON.stringify(now);
    const reset = capsResetAt(now);
    assert.deepEqual(reset, expected, label);
    assertDescribed(reset);
    for (const cap of CAP_NAMES) {
      for (const limit of [null, 0, 5]) {
        for (const counted of [true, false]) {
          const check = checkCap(capped(cap, limit), cap, { used: 1, counted }, now);
          assert.deepEqual(check, expected, `${label} ${cap} ${limit} ${counted}`);
          assertDescribed(check);
        }
      }
    }
    for (const log of [[], [asked('call_1')]]) {
      const today = usageToday(log, SAM, now);
      assert.deepEqual(today, expected, label);
      assertDescribed(today);
    }
  }
});

test('a time that is not text is refused without throwing', () => {
  const expected = refused('now', 'bad-format');
  for (const [name, value] of NOT_TEXT) {
    const now = value as string;
    assert.deepEqual(capsResetAt(now), expected, name);
    assert.deepEqual(usageToday([asked('call_1')], SAM, now), expected, name);
    for (const counted of [true, false]) {
      const check = checkCap(NO_CAPS, 'toolCallsPerDay', { used: 1, counted }, now);
      assert.deepEqual(check, expected, `${name} ${counted}`);
    }
  }
});

// Checking a cap

test('a count that is not a whole number of at least 0 is refused', () => {
  for (const [name, value] of [...NOT_COUNTS, ['null', null] as const]) {
    for (const cap of CAP_NAMES) {
      for (const limit of [null, 0, 5]) {
        for (const counted of [true, false]) {
          const check = checkCap(capped(cap, limit), cap, { used: value as number, counted }, NOW);
          const label = `${name} ${cap} ${limit} ${counted}`;
          assert.deepEqual(check, refused('used', 'not-allowed'), label);
          assertDescribed(check);
        }
      }
    }
  }
});

test('a limit that is not null or a whole number of at least 0 lets no call through', () => {
  for (const [name, value] of NOT_COUNTS) {
    for (const cap of CAP_NAMES) {
      for (const used of [0, 5]) {
        for (const counted of [true, false]) {
          const check = checkCap(capped(cap, value as number), cap, { used, counted }, NOW);
          const label = `${name} ${cap} ${used} ${counted}`;
          assert.deepEqual(check, refused('caps', 'not-allowed'), label);
          assertDescribed(check);
        }
      }
    }
  }
});

test('a cap that does not exist lets no call through', () => {
  for (const cap of ['callsPerDay', '', '__proto__', 'constructor', 'toString']) {
    const check = checkCap(NO_CAPS, cap as CapName, { used: 0, counted: false }, NOW);
    assert.deepEqual(check, refused('caps', 'not-allowed'), cap);
  }
});

test('missing caps let no call through', () => {
  for (const caps of [undefined, null] as unknown as UsageCaps[]) {
    for (const cap of CAP_NAMES) {
      for (const counted of [true, false]) {
        const check = checkCap(caps, cap, { used: 0, counted }, NOW);
        assert.deepEqual(check, refused('caps', 'not-allowed'), `${caps} ${cap} ${counted}`);
      }
    }
  }
});

test('a missing request is refused without throwing', () => {
  for (const request of [undefined, null] as unknown as { used: number; counted: boolean }[]) {
    const check = checkCap(NO_CAPS, 'toolCallsPerDay', request, NOW);
    assert.deepEqual(check, refused('used', 'not-allowed'));
  }
});

test('only `true` skips the cap', () => {
  for (const value of ['false', 'true', '', 1, 0, {}, [], null, undefined]) {
    const counted = value as boolean;
    for (const cap of CAP_NAMES) {
      const check = (used: number) => checkCap(capped(cap, 3), cap, { used, counted }, NOW);
      const label = `${JSON.stringify(value)} ${cap}`;
      assert.deepEqual(check(3), reached(cap, 3), label);
      assert.deepEqual(check(2), { ok: true, value: { used: 3 } }, label);
    }
  }
});

test('a new call is allowed below the cap, and refused at it and above it', () => {
  assert.equal(LIMITS.capPerDay, 1_000_000);
  for (const cap of CAP_NAMES) {
    for (const limit of [0, 1, 2, 500, LIMITS.capPerDay]) {
      const check = (used: number) =>
        checkCap(capped(cap, limit), cap, { used, counted: false }, NOW);
      const label = `${cap} ${limit}`;
      if (limit > 0) {
        assert.deepEqual(check(0), { ok: true, value: { used: 1 } }, label);
        assert.deepEqual(check(limit - 1), { ok: true, value: { used: limit } }, label);
      }
      for (const used of [limit, limit + 1, limit + 1000]) {
        const result = check(used);
        assert.deepEqual(result, reached(cap, limit), `${label}, used ${used}`);
        assertDescribed(result);
      }
    }
  }
});

test('without a cap every call is allowed and counted', () => {
  for (const cap of CAP_NAMES) {
    for (const used of [0, 1, LIMITS.capPerDay, LIMITS.capPerDay + 1]) {
      assert.deepEqual(checkCap(NO_CAPS, cap, { used, counted: false }, NOW), {
        ok: true,
        value: { used: used + 1 },
      });
    }
  }
});

test('a call that was counted before is allowed at any count, and not counted again', () => {
  for (const cap of CAP_NAMES) {
    for (const limit of [null, 0, 1, 3]) {
      for (const used of [0, 1, 2, 3, 4, 50]) {
        assert.deepEqual(
          checkCap(capped(cap, limit), cap, { used, counted: true }, NOW),
          { ok: true, value: { used } },
          `${cap} ${limit}, used ${used}`,
        );
      }
    }
  }
});

test('each cap is checked on its own', () => {
  const fresh = { used: 3, counted: false };
  for (const [caps, open, shut] of [
    [{ toolCallsPerDay: 3, approvalsPerDay: 4 }, 'approvalsPerDay', 'toolCallsPerDay'],
    [{ toolCallsPerDay: 4, approvalsPerDay: 3 }, 'toolCallsPerDay', 'approvalsPerDay'],
    [{ toolCallsPerDay: 3, approvalsPerDay: null }, 'approvalsPerDay', 'toolCallsPerDay'],
    [{ toolCallsPerDay: null, approvalsPerDay: 3 }, 'toolCallsPerDay', 'approvalsPerDay'],
  ] as [UsageCaps, CapName, CapName][]) {
    assert.deepEqual(checkCap(caps, open, fresh, NOW), { ok: true, value: { used: 4 } });
    assert.deepEqual(checkCap(caps, shut, fresh, NOW), reached(shut, 3));
  }
});

test('a lowered cap refuses new calls only, and a raised one works at once', () => {
  for (const cap of CAP_NAMES) {
    const at = (limit: number, counted: boolean) =>
      checkCap(capped(cap, limit), cap, { used: 5, counted }, NOW);
    assert.deepEqual(at(5, false), reached(cap, 5));
    assert.deepEqual(at(2, false), reached(cap, 2));
    assert.deepEqual(at(2, true), { ok: true, value: { used: 5 } });
    assert.deepEqual(at(6, false), { ok: true, value: { used: 6 } });
  }
});

test('a refusal says when the cap resets, on both sides of midnight', () => {
  for (const cap of CAP_NAMES) {
    for (const [now, resetsAt, shown] of [
      ['2027-12-31T23:59:59.999Z', '2028-01-01T00:00:00.000Z', '2028-01-01'],
      ['2028-01-01T00:00:00.000Z', '2028-01-02T00:00:00.000Z', '2028-01-02'],
    ] as const) {
      const result = checkCap(capped(cap, 1), cap, { used: 1, counted: false }, now);
      assert.deepEqual(result, reached(cap, 1, resetsAt));
      assert.ok(!result.ok);
      assert.ok(describeFailure(result).next.includes(`00:00 UTC on ${shown}`));
    }
  }
});

// Counting a day

test('an empty log counts nothing and still says when the caps reset', () => {
  assert.deepEqual(usageToday([], SAM, NOW), {
    ok: true,
    value: { toolCallsToday: 0, approvalsToday: 0, resetsAt: RESET },
  });
});

test('a day runs from 00:00:00.000 up to, not including, the next', () => {
  for (const [day, next] of DAY_ENDS) {
    const edges = [`${day}T23:59:59.999Z`, `${next}T00:00:00.000Z`] as const;
    const log = edges.flatMap((ts, index) => [
      asked(`call_${index}`, ts),
      requested(`a_${index}`, ts),
    ]);
    for (const [index, now] of edges.entries()) {
      assert.deepEqual(counts(log, now), [1, 1], now);
      assert.deepEqual(counts(log.slice(0, 2), now), index === 0 ? [1, 1] : [0, 0], now);
      assert.deepEqual(counts(log.slice(2), now), index === 0 ? [0, 0] : [1, 1], now);
    }
  }
});

test('the same day in another month or year does not count', () => {
  const log = ['2027-02-04', '2026-03-04', '2028-03-04', '2027-04-04'].flatMap((day) => [
    asked(`call_${day}`, `${day}T12:00:00.000Z`),
    requested(`a_${day}`, `${day}T12:00:00.000Z`),
  ]);
  assert.deepEqual(counts(log), [0, 0]);
});

test('an event later on the same day counts', () => {
  const later = '2027-03-04T23:00:00.000Z';
  assert.deepEqual(counts([asked('call_1', later), requested('a_1', later)]), [1, 1]);
});

test('a call counts once, however often it is asked', () => {
  const log = [
    asked('call_1', '2027-03-04T09:00:00.000Z', 'leaseRequired'),
    asked('call_1', '2027-03-04T09:00:01.000Z'),
    asked('call_1', '2027-03-04T09:00:02.000Z'),
    asked('call_2', '2027-03-04T09:00:03.000Z'),
  ];
  assert.deepEqual(counts(log), [2, 0]);
});

test('a call belongs to the day it was first asked', () => {
  const log = [
    asked('call_1', '2027-03-04T23:59:59.999Z'),
    asked('call_1', '2027-03-05T00:00:00.000Z'),
    asked('call_1', '2027-03-06T08:00:00.000Z'),
  ];
  for (const order of [log, log.toReversed()]) {
    assert.deepEqual(counts(order, NOW), [1, 0]);
    assert.deepEqual(counts(order, '2027-03-05T12:00:00.000Z'), [0, 0]);
    assert.deepEqual(counts(order, '2027-03-06T12:00:00.000Z'), [0, 0]);
  }
});

test('a call refused by the cap counts only once it gets past the cap', () => {
  const refusal = asked('call_1', '2027-03-04T09:00:00.000Z', 'capReached');
  assert.deepEqual(counts([refusal]), [0, 0]);
  assert.deepEqual(counts([refusal, asked('call_1', '2027-03-04T10:00:00.000Z')]), [1, 0]);
  const denied = asked('call_1', '2027-03-04T10:00:00.000Z', 'leaseConflict');
  assert.deepEqual(counts([refusal, denied]), [1, 0]);

  const overnight = [refusal, asked('call_1', '2027-03-05T09:00:00.000Z')];
  assert.deepEqual(counts(overnight), [0, 0]);
  assert.deepEqual(counts(overnight, '2027-03-05T12:00:00.000Z'), [1, 0]);
});

test('a call denied for any other reason counts', () => {
  const codes = core.ERROR_CODES.filter((code) => code !== 'capReached');
  for (const code of codes) assert.deepEqual(counts([asked('call_1', NOW, code)]), [1, 0], code);
  const log = codes.map((code) => asked(`call_${code}`, NOW, code));
  assert.deepEqual(counts(log), [codes.length, 0]);
});

test('an approval request counts once', () => {
  const log = [requested('a_1'), requested('a_1'), requested('a_2')];
  assert.deepEqual(counts(log), [0, 2]);
});

test('ids that look like built-in names are counted like any other', () => {
  const ids = ['__proto__', 'constructor', 'toString', '0', '-0'];
  const log = ids.flatMap((id) => [asked(id), asked(id), requested(id)]);
  assert.deepEqual(counts(log), [ids.length, ids.length]);
});

test('other kinds of event count nothing', () => {
  const outcome = {
    callId: 'call_9',
    toolName: 'Edit',
    paths: null,
    durationMs: 12,
    offline: false,
    occurredAt: NOW,
  };
  const log: RoomEvent[] = [
    { ...envelope(NOW, {}), kind: 'tool.completed', data: outcome },
    { ...envelope(NOW, {}), kind: 'tool.failed', data: { ...outcome, callId: 'call_10' } },
    {
      ...envelope(NOW, { actor_id: ANA, client: 'dashboard' }),
      kind: 'approval.decided',
      data: { approvalId: 'a_9', state: 'approved', soleHumanSelfApproval: false },
    },
    { ...envelope(NOW, {}), kind: 'approval.used', data: { approvalId: 'a_9' } },
    { ...envelope(NOW, {}), kind: 'turn.ended', data: {} },
  ];
  assert.deepEqual(counts(log), [0, 0]);
});

test('an event the server records for a person does not add to their count', () => {
  const bySystem: Partial<Envelope> = { actor_id: 'system', client: 'server' };
  const log: RoomEvent[] = [
    asked('call_1'),
    requested('a_1'),
    { ...envelope(NOW, bySystem), kind: 'approval.expired', data: { approvalId: 'a_2' } },
    { ...envelope(NOW, bySystem), kind: 'session.ended', data: { sessionId: 's_1' } },
  ];
  assert.deepEqual(counts(log), [1, 1]);
});

const ACTORS: Partial<Envelope>[] = [
  { actor_id: 'agent:claude-code:s_1' },
  { actor_id: 'agent:claude-code:s_2' },
  { actor_id: 'agent:codex:s_3', client: 'codex' },
  { actor_id: 'subagent:claude-code:sa_1' },
  { actor_id: 'subagent:codex:sa_2', client: 'codex' },
  { actor_id: SAM, client: 'cli' },
];

test("all of a person's sessions and sub-agents share one count", () => {
  const log = ACTORS.flatMap((actor, index) => [
    asked(`call_${index}`, NOW, null, actor),
    requested(`a_${index}`, NOW, actor),
  ]);
  assert.deepEqual(counts(log), [ACTORS.length, ACTORS.length]);
});

test('a private event counts like a shared one', () => {
  const hidden: Partial<Envelope> = { channel: 'private' };
  const log = [asked('call_1', NOW, null, hidden), requested('a_1', NOW, hidden)];
  assert.deepEqual(counts(log), [1, 1]);
});

test("another person's use is not counted, even with the same ids", () => {
  const yesterday = '2027-03-03T12:00:00.000Z';
  const log = [
    asked('call_1', yesterday, null, { on_behalf_of: ANA }),
    asked('call_1', NOW),
    asked('call_2', NOW, null, { on_behalf_of: ANA }),
    asked('call_3', NOW, null, { on_behalf_of: ANA }),
    requested('a_1', NOW, { on_behalf_of: ANA }),
    asked('call_4', NOW, null, { on_behalf_of: 'human:m_sam2' }),
    requested('a_2', NOW, { on_behalf_of: 'human:m_sam2' }),
  ];
  assert.deepEqual(counts(log), [1, 0]);
  assert.deepEqual(counts(log, NOW, ANA), [2, 1]);
  assert.deepEqual(counts(log, NOW, 'human:m_sa'), [0, 0]);
});

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length === 0) return [[]];
  return items.flatMap((item, index) =>
    permutations(items.toSpliced(index, 1)).map((rest) => [item, ...rest]),
  );
}

test('the order of the events does not matter', () => {
  const log = [
    asked('call_1', '2027-03-03T23:00:00.000Z'),
    asked('call_1', '2027-03-04T01:00:00.000Z'),
    asked('call_2', '2027-03-04T02:00:00.000Z', 'capReached'),
    asked('call_2', '2027-03-04T03:00:00.000Z'),
    asked('call_2', '2027-03-05T03:00:00.000Z'),
    requested('a_1', '2027-03-04T04:00:00.000Z'),
  ];
  for (const order of permutations(log)) {
    assert.deepEqual(counts(order), [1, 1], order.map(({ ts }) => ts).join());
  }
});

test('a very long log is counted without throwing', () => {
  const [call, approval] = [asked('call_0'), requested('a_0')];
  const log: RoomEvent[] = Array.from({ length: 200_000 }, (_, index) =>
    index % 2 === 0
      ? { ...call, data: { ...call.data, callId: `call_${index}` } }
      : { ...approval, data: { ...approval.data, approvalId: `a_${index}` } },
  );
  assert.deepEqual(counts(log), [100_000, 100_000]);
});

test('arguments are never changed, and the same arguments give the same answer', () => {
  const log = deepFreeze([
    asked('call_2', '2027-03-04T15:00:00.000Z'),
    asked('call_1', '2027-03-04T09:00:00.000Z', 'capReached'),
    asked('call_1', '2027-03-04T10:00:00.000Z'),
    requested('a_1', '2027-03-04T08:00:00.000Z'),
  ]);
  const first = usageToday(log, SAM, NOW);
  assert.deepEqual(first, {
    ok: true,
    value: { toolCallsToday: 2, approvalsToday: 1, resetsAt: RESET },
  });
  assert.deepEqual(usageToday(log, SAM, NOW), first);

  const caps = deepFreeze<UsageCaps>({ toolCallsPerDay: 2, approvalsPerDay: 2 });
  for (const counted of [true, false]) {
    for (const used of [1, 2]) {
      const request = deepFreeze({ used, counted });
      const answer = checkCap(caps, 'toolCallsPerDay', request, NOW);
      assert.equal(answer.ok, counted || used < 2);
      assert.deepEqual(checkCap(caps, 'toolCallsPerDay', request, NOW), answer);
    }
  }
});

// Both together

/** Asks for one tool call as the server would: count, check, record. Says if the cap let it through. */
function decide(
  log: RoomEvent[],
  callId: string,
  now: string,
  limit: number,
  otherwise: ErrorCode | null = null,
  actor: Partial<Envelope> = {},
): boolean {
  const counted = log.some(
    ({ kind, data, on_behalf_of }) =>
      on_behalf_of === SAM &&
      kind === 'tool.decided' &&
      data.callId === callId &&
      data.code !== 'capReached',
  );
  const used = usage(log, now).toolCallsToday;
  const caps = capped('toolCallsPerDay', limit);
  const result = checkCap(caps, 'toolCallsPerDay', { used, counted }, now);
  log.push(asked(callId, now, result.ok ? otherwise : 'capReached', actor));
  // What the check promised is what the log now shows.
  assert.equal(usage(log, now).toolCallsToday, result.ok ? result.value.used : used, callId);
  return result.ok;
}

test("over a simulated day, exactly the cap's number of calls gets through", () => {
  const limit = 25;
  const log: RoomEvent[] = [];
  const through = new Set<string>();
  for (let index = 0; index < 60; index += 1) {
    const callId = `call_${index}`;
    const minute = String(index).padStart(2, '0');
    const actor = ACTORS[index % ACTORS.length] ?? {};
    const code = index % 4 === 1 ? 'leaseRequired' : null;
    const at = (second: string) => `2027-03-04T10:${minute}:${second}.000Z`;
    const allowed = decide(log, callId, at('00'), limit, code, actor);
    // Asking again changes neither the answer nor the count.
    assert.equal(decide(log, callId, at('01'), limit, code, actor), allowed, callId);
    if (allowed) through.add(callId);
    log.push(asked(callId, at('02'), null, { on_behalf_of: ANA }));
  }
  assert.deepEqual(
    [...through],
    Array.from({ length: limit }, (_, index) => `call_${index}`),
  );
  assert.deepEqual(counts(log, '2027-03-04T23:59:59.999Z'), [limit, 0]);

  // A call that was counted still gets through, at the limit and after a cut.
  assert.equal(decide(log, 'call_0', '2027-03-04T12:00:00.000Z', limit), true);
  assert.equal(decide(log, 'call_0', '2027-03-04T12:00:01.000Z', 1), true);
  // A raised cap lets a refused call through at once, and only as many as it was raised by.
  assert.equal(decide(log, 'call_30', '2027-03-04T13:00:00.000Z', limit + 1), true);
  assert.equal(decide(log, 'call_31', '2027-03-04T13:00:01.000Z', limit + 1), false);

  // Nothing opens a millisecond early. At midnight a new day starts, and old calls stay free.
  assert.equal(decide(log, 'call_31', '2027-03-04T23:59:59.999Z', limit), false);
  const midnight = '2027-03-05T00:00:00.000Z';
  assert.deepEqual(counts(log, midnight), [0, 0]);
  assert.equal(decide(log, 'call_0', midnight, 1), true);
  assert.deepEqual(counts(log, midnight), [0, 0]);
  assert.equal(decide(log, 'call_31', midnight, 1), true);
  assert.equal(decide(log, 'call_32', midnight, 1), false);
  assert.deepEqual(counts(log, midnight), [1, 0]);
});

test("over a simulated day, exactly the cap's number of approval requests gets through", () => {
  const caps: UsageCaps = { toolCallsPerDay: 0, approvalsPerDay: 7 };
  const log: RoomEvent[] = [];
  for (let index = 0; index < 20; index += 1) {
    const now = `2027-03-04T${String(index).padStart(2, '0')}:00:00.000Z`;
    const used = usage(log, now).approvalsToday;
    const result = checkCap(caps, 'approvalsPerDay', { used, counted: false }, now);
    assert.deepEqual(
      result,
      index < 7 ? { ok: true, value: { used: index + 1 } } : reached('approvalsPerDay', 7),
    );
    if (result.ok) log.push(requested(`a_${index}`, now));
  }
  assert.deepEqual(counts(log), [0, 7]);
});

test('the last day that a timestamp can name has no reset, so it is refused', () => {
  const field = {
    ok: false,
    code: 'invalidInput',
    params: { field: 'now', problem: 'bad-format' },
  };
  assert.deepEqual(capsResetAt('9999-12-31T00:00:00.000Z'), field);
  assert.deepEqual(capsResetAt('9999-12-30T23:59:59.999Z'), {
    ok: true,
    value: '9999-12-31T00:00:00.000Z',
  });
});

test('an approval request logged on two days counts on the first one only', () => {
  const log = [
    requested('a_1', '2027-03-04T01:00:00.000Z'),
    requested('a_1', '2027-03-03T23:00:00.000Z'),
  ];
  assert.deepEqual(counts(log), [0, 0]);
  assert.deepEqual(counts(log, '2027-03-03T12:00:00.000Z'), [0, 1]);
});

test('an event with a malformed time counts for nothing', () => {
  for (const ts of ['2027-03-04', '2027-03-04T25:00:00.000Z', '2027-03-04T10:00:00Z', '']) {
    assert.deepEqual(counts([asked('call_1', ts), requested('a_1', ts)]), [0, 0], ts);
  }
});

test('an event whose time is not text counts for nothing, and the others still count', () => {
  for (const [name, value] of NOT_TEXT) {
    const ts = value as string;
    const log: RoomEvent[] = [
      { ...asked('call_1'), ts },
      { ...requested('a_1'), ts },
      asked('call_2'),
      requested('a_2'),
    ];
    assert.deepEqual(counts(log), [1, 1], name);
  }
});
