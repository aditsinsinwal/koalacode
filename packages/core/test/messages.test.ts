import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  describeFailure,
  ERROR_CODES,
  type ErrorCode,
  type ErrorParams,
  type FailMode,
  type Failure,
  type InputProblem,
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

/** Failures as an older or newer server, or a broken one, could send them. */
const describeAny = (code: unknown, params: unknown) =>
  describeFailure({ code, params } as unknown as Failure);

function assertReadable({ message, next }: { message: string; next: string }, label: string) {
  for (const text of [message, next]) {
    assert.match(text, /^[\w`][^\n]*\.$/, label);
    assert.doesNotMatch(
      text,
      /undefined|null|NaN|\[object|native code|``| {2}/,
      `${label}: ${text}`,
    );
  }
}

test('a code we do not know still gets a sentence and a next step', () => {
  for (const code of ['leaseFrozen', 'constructor', 'toString', '__proto__', '', undefined, 5]) {
    for (const params of [{ reason: 'role' }, {}, null, undefined]) {
      assert.deepEqual(
        describeAny(code, params),
        {
          message: 'The room server refused this for a reason your koalacode does not know.',
          next: 'Run `koala doctor` to compare versions.',
        },
        String(code),
      );
    }
  }
});

test('parameters that cannot be read still give a sentence', () => {
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  const throwing = new Proxy(
    {},
    {
      get() {
        throw new Error('unreadable');
      },
    },
  );
  for (const params of [revoked.proxy, throwing]) {
    const { message, next } = describeAny('leaseConflict', params);
    assert.ok(message.length > 0 && next.length > 0);
  }
});

test('missing, mistyped and unknown parameters never break a message', () => {
  const odd = [
    undefined,
    null,
    5,
    true,
    '',
    'bogus',
    'constructor',
    '__proto__',
    {},
    [],
    [null],
    [5],
  ];
  const rows: [unknown, unknown][] = [
    ...ERROR_CODES.flatMap((code) => odd.map((params): [unknown, unknown] => [code, params])),
    ...VARIANTS.flatMap(({ code, params }) =>
      Object.keys(params).flatMap((name) =>
        odd.map((value): [unknown, unknown] => [code, { ...params, [name]: value }]),
      ),
    ),
  ];
  for (const [code, params] of rows) {
    const label = JSON.stringify({ code, params });
    let described: ReturnType<typeof describeFailure> | undefined;
    assert.doesNotThrow(() => {
      described = describeAny(code, params);
    }, label);
    assert.ok(described, label);
    assertReadable(described, label);
  }
});

test('an unknown value is not described as one we know', () => {
  const rows: [ErrorCode, string, string[]][] = [
    ['roleDenied', 'reason', ['role', 'person-only', 'own-request']],
    ['capReached', 'cap', ['toolCallsPerDay', 'approvalsPerDay']],
    ['versionMismatch', 'upgrade', ['client', 'server']],
    ['notFound', 'what', ['endpoint', 'item']],
    ['alreadyDecided', 'what', ['approval', 'handoff']],
    ['tokenInvalid', 'reason', ['missing', 'expired', 'revoked', 'invite-invalid']],
    ['principalUnresolved', 'reason', ['unknown-session', 'session-ended', 'too-deep']],
    ['roomUnreachable', 'reason', ['no-connection', 'timeout', 'server-error']],
  ];
  for (const [code, name, known] of rows) {
    const messageFor = (value: string) =>
      describeAny(code, { ...ERROR_EXAMPLES[code], [name]: value }).message;
    for (const value of known) {
      assert.notEqual(messageFor('bogus'), messageFor(value), `${code} ${name}: ${value}`);
    }
  }
});

test('a problem without a field still reads as a sentence', () => {
  const messageFor = (problem: InputProblem) =>
    describeFailure(failure('invalidInput', { field: null, problem })).message;
  assert.equal(
    messageFor('unknown-field'),
    'The request has a field the room server does not know.',
  );
  assert.equal(messageFor('wrong-type'), 'One of the values has the wrong type.');
  for (const problem of ['missing', 'bad-format', 'not-allowed', 'too-long', 'too-many'] as const) {
    assert.match(messageFor(problem), /^A value (?!.*\bvalue\b)[^`]+\.$/, problem);
  }
});

test('your own request, a pending approval and a closed room each say what to do', () => {
  assert.deepEqual(describeFailure(failure('roleDenied', { reason: 'own-request' })), {
    message: "You can't approve or deny your own request.",
    next: 'Ask another member who can approve it.',
  });
  assert.equal(
    describeFailure(failure('approvalPending', ERROR_EXAMPLES.approvalPending)).next,
    'Run `koala status` to see when it is decided. It expires at 12:40 UTC on 2027-03-05.',
  );
  const next = (failMode: FailMode | null) =>
    describeFailure(failure('roomUnreachable', { reason: 'timeout', failMode })).next;
  assert.equal(
    next('closed'),
    'Nothing can run until the room is back. Run `koala doctor` to find the problem.',
  );
  assert.equal(next(null), 'Run `koala doctor` to find the problem.');
});
