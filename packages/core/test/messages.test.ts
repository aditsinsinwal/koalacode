import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  describeFailure,
  ERROR_CODES,
  type ErrorCode,
  type ErrorParams,
  type Failure,
} from '../src/index.ts';
import { ERROR_EXAMPLES } from './api-examples.ts';

const failure = <C extends ErrorCode>(code: C, params: ErrorParams[C]): Failure =>
  ({ code, params }) as Failure;

/** Every variant of every code, so that no branch of the catalogue goes unread. */
const ROLES = ['owner', 'operator'] as const;
const VARIANTS: Failure[] = [
  ...ERROR_CODES.map((code) => failure(code, ERROR_EXAMPLES[code])),
  failure('roleDenied', { reason: 'person-only' }),
  failure('roleDenied', { reason: 'own-request' }),
  failure('leaseRequired', { paths: [] }),
  ...(['destructive', 'protected-path', 'lease-break', 'role-change'] as const).flatMap(
    (actionClass) =>
      (['none', 'denied', 'expired', 'used'] as const).map((previous) =>
        failure('approvalRequired', {
          actionClass,
          approvers: [...ROLES],
          previous,
          callId: null,
        }),
      ),
  ),
  failure('protectedPath', { paths: ['a'], approvers: [], callId: null }),
  failure('capReached', {
    cap: 'approvalsPerDay',
    limit: 3,
    resetsAt: '2027-03-05T00:00:00.000Z',
  }),
  ...(['unknown-session', 'session-ended', 'unknown-subagent', 'cycle', 'too-deep'] as const).map(
    (reason) => failure('principalUnresolved', { reason }),
  ),
  ...(['no-connection', 'timeout', 'server-error'] as const).flatMap((reason) =>
    (['closed', 'open-reads', 'open', null] as const).map((failMode) =>
      failure('roomUnreachable', { reason, failMode }),
    ),
  ),
  ...(
    [
      'not-json',
      'missing',
      'unknown-field',
      'wrong-type',
      'bad-format',
      'not-allowed',
      'too-long',
      'too-many',
      'too-large',
      'name-taken',
      'last-owner',
      'room-exists',
    ] as const
  ).flatMap((problem) => [
    failure('invalidInput', { field: 'title', problem }),
    failure('invalidInput', { field: null, problem }),
  ]),
  ...(['missing', 'unknown', 'expired', 'revoked', 'invite-invalid', 'setup-invalid'] as const).map(
    (reason) => failure('tokenInvalid', { reason }),
  ),
  failure('versionMismatch', { serverVersion: '1.3', requestVersion: null, upgrade: 'client' }),
  failure('notFound', { what: 'endpoint' }),
  failure('alreadyDecided', { what: 'handoff' }),
];

test('every failure has a sentence and a one-line next step, and shows no raw code', () => {
  for (const variant of VARIANTS) {
    const { message, next } = describeFailure(variant);
    const label = JSON.stringify(variant);
    for (const text of [message, next]) {
      assert.match(text, /^[A-Za-z`][^\n]*\.$/, `${label}: ${text}`);
      assert.doesNotMatch(text, /undefined|null|NaN|\[object|``/, label);
      for (const code of ERROR_CODES) assert.ok(!text.includes(code), `${label}: ${text}`);
    }
  }
});

test('a lease conflict says who, what, until when, and how to ask', () => {
  assert.deepEqual(describeFailure(failure('leaseConflict', ERROR_EXAMPLES.leaseConflict)), {
    message: 'sam (using Claude Code) holds `src/api/**` until 14:30 UTC on 2027-03-04.',
    next: 'Run `koala nudge sam "can I have src/api/**?"` or pick another task.',
  });
});

test('the caller can show times its own way', () => {
  const { message } = describeFailure(failure('leaseConflict', ERROR_EXAMPLES.leaseConflict), {
    formatTime: () => '14:30',
  });
  assert.match(message, /until 14:30\.$/);
});

test('a value a shell would act on never reaches a suggested command', () => {
  const hostile = [
    '$(touch x)',
    '`touch x`',
    'a"; touch x; "',
    '-rf',
    'a b',
    'a\\',
    '!!',
    'a\ntouch x',
  ];
  for (const value of hostile) {
    const claim = describeFailure(failure('leaseRequired', { paths: [value] }));
    assert.equal(claim.next, 'Run `koala claim "<path>"`, then try again.', value);
    const nudge = describeFailure(
      failure('leaseConflict', {
        ...ERROR_EXAMPLES.leaseConflict,
        holderName: value,
        globs: [value],
      }),
    );
    assert.equal(
      nudge.next,
      'Run `koala nudge <name> "can I have those files?"` or pick another task.',
      value,
    );
  }
});

test('hidden characters are removed from values, and long values are cut', () => {
  const hidden = '\u001b[31mred\u202e\u200b\u2028\u0007`';
  const { message } = describeFailure(failure('leaseRequired', { paths: [hidden] }));
  assert.equal(message, "You have not claimed `[31mred`, so you can't edit there yet.");
  const long = describeFailure(failure('leaseRequired', { paths: ['a'.repeat(5000)] }));
  assert.ok(long.message.length < 200);
  assert.ok(long.next.length < 200);
});

test('a long list shows three values and counts the rest', () => {
  const { message } = describeFailure(
    failure('leaseRequired', { paths: ['a', 'b', 'c', 'd', 'e'] }),
  );
  assert.match(message, /`a`, `b`, `c` and 2 more/);
});
