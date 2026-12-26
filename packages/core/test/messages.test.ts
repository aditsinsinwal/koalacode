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
  parseQuery,
  parseRequest,
} from '../src/index.ts';
import { ERROR_EXAMPLES, EXAMPLES } from './api-examples.ts';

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

// KC-108: what is wanted, when a value has the wrong format.

const PATH_HINT =
  'Write it from the top of the repository, with `/` between the parts and no `.` or `..`.';
const NAME_HINT = 'Use lower-case letters, digits and `-`.';
const COMMIT_HINT = "Use the commit's hash, 7 to 64 characters of 0-9 and a-f.";
const BRANCH_HINT = 'Give the branch name on one line.';
const WORKTREE_HINT = "Give the folder's name, not its path.";
const TIME_HINT = 'Use a UTC time such as 2027-03-04T10:00:00.000Z.';
const COPY_HINT = 'Copy it again, all of it.';
const NO_HINT = 'Correct it and try again.';

test('a value in the wrong format gets a hint that says what is wanted', () => {
  const rows: [string, string][] = [
    ['globs', PATH_HINT],
    ['globs[0]', PATH_HINT],
    ['changes.globs[3]', PATH_HINT],
    ['paths[12]', PATH_HINT],
    ['events[0].data.paths[1]', PATH_HINT],
    ['protectedPaths[0]', PATH_HINT],
    ['name', NAME_HINT],
    ['ownerName', NAME_HINT],
    ['setupCode', COPY_HINT],
    ['inviteCode', COPY_HINT],
    ['commit', COMMIT_HINT],
    ['branch', BRANCH_HINT],
    ['worktree', WORKTREE_HINT],
    ['events[0].data.occurredAt', TIME_HINT],
    ['expiresAt', TIME_HINT],
    ['cursor', COPY_HINT],
    ['since', COPY_HINT],
  ];
  for (const [field, next] of rows) {
    assert.deepEqual(
      describeFailure(failure('invalidInput', { field, problem: 'bad-format' })),
      { message: `\`${field}\` is not in the expected format.`, next },
      field,
    );
  }
});

test('any other field in the wrong format keeps the general hint', () => {
  const fields = ['title', 'text', 'taskId', 'after', 'limit', 'leaseIds[0]', 'Koala-Session'];
  // Only the last name counts, and it has to be the whole name.
  fields.push('globs.title', 'commit.text', 'globs[0].id', 'myglobs', 'roomName', 'Commit');
  fields.push('format', 'createdat', 'At.text', 'occurredAt.text');
  // Names that every object has are not in the table.
  fields.push('__proto__', 'constructor', 'toString', 'hasOwnProperty', 'data.__proto__');
  fields.push('__proto__[0]', '.', '[0]', 'globs.', ' ');
  for (const field of fields) {
    const { next } = describeFailure(failure('invalidInput', { field, problem: 'bad-format' }));
    assert.equal(next, NO_HINT, field);
  }
  for (const field of [null, undefined, '', 5, {}, ['globs']]) {
    assert.deepEqual(describeAny('invalidInput', { field, problem: 'bad-format' }), {
      message: 'A value is not in the expected format.',
      next: NO_HINT,
    });
  }
});

test('only a wrong format gets a format hint', () => {
  const rows: [InputProblem, string][] = [
    ['missing', 'Add it and try again.'],
    ['wrong-type', NO_HINT],
    ['not-allowed', 'Choose one of the allowed values and try again.'],
    ['too-long', 'Shorten it and try again.'],
    ['too-many', 'Send fewer at a time.'],
  ];
  for (const [problem, next] of rows) {
    for (const field of ['globs', 'name', 'commit', 'branch', 'worktree', 'occurredAt', 'since']) {
      assert.equal(describeFailure(failure('invalidInput', { field, problem })).next, next);
    }
  }
});

test('a refusal from the checks leads to the hint for its field', () => {
  const nextFor = (result: ReturnType<typeof parseRequest | typeof parseQuery>) => {
    assert.ok(!result.ok);
    assert.equal(result.params.problem, 'bad-format');
    return describeFailure(result).next;
  };
  const session = EXAMPLES['POST /v1/sessions'].request;
  const handoff = EXAMPLES['POST /v1/handoffs'].request;
  const rows: [ReturnType<typeof parseRequest | typeof parseQuery>, string][] = [
    [parseRequest('POST /v1/leases', { globs: ['src/**', './docs'] }), PATH_HINT],
    [parseRequest('PATCH /v1/settings', { protectedPaths: ['/etc'] }), PATH_HINT],
    [parseRequest('POST /v1/members', { name: 'Sam', role: 'operator' }), NAME_HINT],
    [parseRequest('POST /v1/handoffs', { ...handoff, commit: 'HEAD' }), COMMIT_HINT],
    [parseRequest('POST /v1/sessions', { ...session, branch: 'a\nb' }), BRANCH_HINT],
    [parseRequest('POST /v1/sessions', { ...session, worktree: 'a/b' }), WORKTREE_HINT],
    [parseQuery('GET /v1/tasks', [['cursor', 'a b']]), COPY_HINT],
    [parseQuery('GET /v1/brief', [['since', 'a b']]), COPY_HINT],
    [parseQuery('GET /v1/tasks', [['limit', 'five']]), NO_HINT],
    [parseQuery('GET /v1/events', [['after', 'a.b']]), NO_HINT],
  ];
  for (const [result, next] of rows) assert.equal(nextFor(result), next, JSON.stringify(result));
});

// KC-108: whatever it is given, it answers.

const UNKNOWN_FAILURE = {
  message: 'The room server refused this for a reason your koalacode does not know.',
  next: 'Run `koala doctor` to compare versions.',
};
const fail = (): never => {
  throw new Error('unreadable');
};

test('something that is not a failure gets the unknown message', () => {
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  const throwing = {
    get code() {
      return fail();
    },
    params: {},
  };
  const rows: [string, unknown][] = [
    ['null', null],
    ['undefined', undefined],
    ['a string', 'leaseConflict'],
    ['an empty string', ''],
    ['a number', 5],
    ['a getter that throws', throwing],
    ['a proxy that throws', new Proxy({}, { get: fail })],
    ['a revoked proxy', revoked.proxy],
  ];
  for (const [label, value] of rows) {
    assert.deepEqual(describeFailure(value as Failure), UNKNOWN_FAILURE, label);
  }
});

test('parameters behind a getter that throws still give a sentence', () => {
  const value = {
    code: 'leaseConflict',
    get params() {
      return fail();
    },
  };
  assertReadable(describeFailure(value as unknown as Failure), 'params');
});

const TIMED = (['leaseConflict', 'approvalPending', 'capReached'] as const).map((code) =>
  failure(code, ERROR_EXAMPLES[code]),
);

test('options that are null or of the wrong type count as none', () => {
  for (const item of TIMED) {
    const plain = describeFailure(item);
    assert.match(plain.message + plain.next, /\d\d:\d\d UTC on \d{4}-/);
    for (const options of [null, undefined, 5, 'text', true, [], {}]) {
      assert.deepEqual(describeFailure(item, options as never), plain, `${item.code} ${options}`);
    }
  }
});

test('a formatter that throws or gives no text falls back to UTC', () => {
  const formatters: [string, unknown][] = [
    ['throws', fail],
    ['undefined', () => undefined],
    ['null', () => null],
    ['a number', () => 5],
    ['an object', () => ({})],
    ['a promise', async () => '14:30'],
    ['text that cannot be made', () => ({ toString: fail })],
    ['not a function', 'HH:mm'],
    ['null instead of a function', null],
  ];
  for (const item of TIMED) {
    for (const [label, formatTime] of formatters) {
      const described = describeFailure(item, { formatTime } as never);
      assert.deepEqual(described, describeFailure(item), `${item.code}: ${label}`);
    }
  }
});
