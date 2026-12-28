/** KC-101. KC-127. Requests, queries, path ids and headers are checked once, strictly, and never changed. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  API_VERSION,
  describeFailure,
  ENDPOINTS,
  type Endpoint,
  HEADERS,
  type InputProblem,
  LIMITS,
  parseHeaders,
  parseId,
  parseQuery,
  parseRequest,
  REPORTABLE_KINDS,
  type ReportableKind,
} from '../src/index.ts';
import { EXAMPLES } from './api-examples.ts';
import {
  deepFreeze,
  isTree,
  nodes,
  refused,
  roomToken,
  SECRETS,
  withField,
  withoutField,
} from './helpers.ts';

const endpoints = Object.keys(ENDPOINTS) as Endpoint[];
const withBody = endpoints.filter((endpoint) => EXAMPLES[endpoint].request !== null);
const withQuery: Endpoint[] = [
  'GET /v1/events',
  'GET /v1/approvals',
  'GET /v1/brief',
  'GET /v1/decisions',
  'GET /v1/tasks',
  'GET /v1/handoffs',
  'GET /v1/nudges',
];

const HASH = `hmac-sha256:${'0a'.repeat(32)}`;
const CANARY = 'canary';
const repeat = <T>(count: number, value: T): T[] => new Array<T>(count).fill(value);
const show = (value: unknown) => (JSON.stringify(value) ?? String(value)).slice(0, 80);
const pathsIn = (endpoint: Endpoint) => nodes(EXAMPLES[endpoint].request).slice(1);

/** Fields in the examples that may be left out. */
const OPTIONAL: Partial<Record<Endpoint, string[]>> = {
  'POST /v1/leases': ['minutes', 'taskId'],
  'POST /v1/tasks': ['text', 'globs'],
  'PATCH /v1/tasks/{id}': ['state'],
  'POST /v1/handoffs': ['taskId', 'branch', 'commit', 'worktree', 'leaseIds'],
  'PATCH /v1/members/{id}': ['role'],
  'PATCH /v1/settings': ['retention'],
};

/** Fields in the examples that may be null. */
const NULLABLE: Partial<Record<Endpoint, string[]>> = {
  'POST /v1/sessions': ['worktree', 'branch'],
  'POST /v1/sessions/{id}/subagents': ['parentSubagentId'],
  'POST /v1/decide': ['paths', 'destructive'],
  'POST /v1/events': ['data.paths', 'subagentId', 'causationId'].map((path) => `events[0].${path}`),
  'PATCH /v1/tasks/{id}': ['assigneeId', 'expectedAssigneeId'],
  'POST /v1/handoffs': ['to.client'],
};

for (const endpoint of endpoints) {
  test(`${endpoint}: the example request and query are accepted as they are`, () => {
    const { request, query } = EXAMPLES[endpoint];
    const result = parseRequest(endpoint, deepFreeze(structuredClone(request)));
    assert.deepEqual(result, { ok: true, value: request });
    const pairs = Object.entries(query ?? {}).map(([key, value]): [string, string] => [
      key,
      String(value),
    ]);
    assert.deepEqual(parseQuery(endpoint, new URLSearchParams(pairs)), {
      ok: true,
      value: query ?? (withQuery.includes(endpoint) ? {} : null),
    });
  });
}

for (const endpoint of withBody) {
  const example = EXAMPLES[endpoint].request;

  test(`${endpoint}: an unknown field is refused at every level`, () => {
    for (const { path, value } of nodes(example)) {
      if (!isTree(value) || Array.isArray(value)) continue;
      const field = path === '' ? 'surprise' : `${path}.surprise`;
      assert.deepEqual(
        parseRequest(endpoint, withField(example, field, 1)),
        refused(field, 'unknown-field'),
      );
    }
  });

  test(`${endpoint}: every field is required unless the types make it optional`, () => {
    for (const { path } of pathsIn(endpoint)) {
      if (path.endsWith(']')) continue;
      const body = withoutField(example, path);
      const expected = OPTIONAL[endpoint]?.includes(path)
        ? { ok: true, value: body }
        : refused(path, 'missing');
      assert.deepEqual(parseRequest(endpoint, body), expected, path);
    }
  });

  test(`${endpoint}: every field refuses another type, and null unless it is nullable`, () => {
    for (const { path, value } of pathsIn(endpoint)) {
      const other = typeof value === 'boolean' ? 1 : true;
      assert.deepEqual(
        parseRequest(endpoint, withField(example, path, other)),
        refused(path, 'wrong-type'),
        path,
      );
      const asText = { number: ['5', String(value)], boolean: ['true', 'false'] };
      for (const text of asText[typeof value as keyof typeof asText] ?? []) {
        assert.deepEqual(
          parseRequest(endpoint, withField(example, path, text)),
          refused(path, 'wrong-type'),
          `${path}: ${text} as text`,
        );
      }
      if (endpoint === 'POST /v1/decide' && path === 'paths') continue; // a rule of its own, below
      const body = withField(example, path, null);
      const expected = NULLABLE[endpoint]?.includes(path)
        ? { ok: true, value: body }
        : refused(path, 'wrong-type');
      assert.deepEqual(parseRequest(endpoint, body), expected, `${path}: null`);
    }
  });

  test(`${endpoint}: a refused value is never repeated`, () => {
    const bodies = [
      CANARY,
      [CANARY],
      withField(example, `${CANARY} key`, CANARY),
      ...pathsIn(endpoint).map(({ path }) => withField(example, path, `${CANARY}\u0000`)),
    ];
    for (const body of bodies) {
      const result = parseRequest(endpoint, body);
      assert.equal(result.ok, false, show(body));
      assert.ok(!JSON.stringify(result).includes(CANARY), show(result));
    }
  });

  test(`${endpoint}: a body that is not an object is refused as a whole`, () => {
    for (const body of [undefined, null, [], [example], 'text', 5, true]) {
      assert.deepEqual(parseRequest(endpoint, body), refused(null, 'wrong-type'), show(body));
    }
  });
}

test('an endpoint without a body takes nothing else', () => {
  for (const endpoint of endpoints.filter((name) => !withBody.includes(name))) {
    assert.deepEqual(parseRequest(endpoint, undefined), { ok: true, value: null });
    for (const body of [{}, [], '', 0, false, { a: 1 }]) {
      assert.deepEqual(parseRequest(endpoint, body), refused(null, 'not-allowed'), endpoint);
    }
  }
});

test('the result is a new value that shares nothing with the input', () => {
  for (const endpoint of withBody) {
    const body = structuredClone(EXAMPLES[endpoint].request);
    const result = parseRequest(endpoint, body);
    assert.ok(result.ok, endpoint);
    const given = new Set(nodes(body).map((node) => node.value));
    for (const { path, value } of nodes(result.value)) {
      assert.ok(!isTree(value) || !given.has(value), `${endpoint} ${path}`);
    }
  }
});

/** Puts `value` at `path` in the endpoint's example. `field` is `path` unless given. */
type Row = [Endpoint, path: string, value: unknown, field?: string];

const BAD_PATHS = [
  '',
  '/etc/hosts',
  'a//b',
  'a/',
  '.',
  './a',
  'a/./b',
  '..',
  '../a',
  'a/../b',
  'a/..',
  'a\\b',
  'C:/a',
  'a\nb',
  'a\u0000',
  '\ud800',
];
const BAD_GLOBS = [...BAD_PATHS, 'src/**x', 'a**/b', 'src/**.ts', '***'];
const BAD_IDS = ['', 'a b', 'a.b', 'a/b', 'é', 'a\n', '../a'];
const BAD_CODES = ['', 'a b', 'a/b', 'a+b', 'é', 'a\n'];
const BAD_LINES = [
  'a\nb',
  'a\rb',
  'a\tb',
  'a\u0000',
  'a\u001b[1m',
  'a\u007f',
  'a\u0085',
  'a\u2028b',
  'a\u2029b',
  '\udc00',
];
const BLANK = ['', ' ', '   '];
const BAD_TIMES = [
  '',
  '2027-02-29T12:00:00.000Z',
  '2027-13-01T12:00:00.000Z',
  '2027-03-04T24:00:00.000Z',
  '2027-03-04T23:59:60.000Z',
  '2027-03-04T12:00:00Z',
  '2027-03-04T12:00:00.000',
  '2027-03-04T12:00:00.000+00:00',
  '2027-03-04 12:00:00.000Z',
  '2027-03-04T12:00:00.000Z\n',
];

const each = (endpoint: Endpoint, path: string, values: readonly unknown[]): Row[] =>
  values.map((value) => [endpoint, path, value]);
const inList = (endpoint: Endpoint, path: string, values: readonly unknown[]): Row[] =>
  values.map((value) => [endpoint, path, [value], `${path}[0]`]);
const RULE = 'settings.approvalPolicy.lease-break';
const EVENT = 'events[0]';

/** Every list of paths or globs. */
const IN_REPO = [
  ['POST /v1/decide', 'paths'],
  ['POST /v1/leases', 'globs'],
  ['POST /v1/tasks', 'globs'],
  ['PATCH /v1/settings', 'protectedPaths'],
] as const;
const parts = (count: number) => Array(count).fill('a').join('/');

const REFUSED: Partial<Record<InputProblem, Row[]>> = {
  'bad-format': [
    ...each('POST /v1/decide', 'callId', BAD_IDS),
    ...each('POST /v1/sessions', 'sessionId', BAD_IDS),
    ...inList('POST /v1/nudges/read', 'nudgeIds', BAD_IDS),
    ...inList('POST /v1/decide', 'paths', BAD_PATHS),
    ...inList('POST /v1/leases', 'globs', BAD_GLOBS),
    ...inList('POST /v1/tasks', 'globs', BAD_GLOBS),
    ...inList('PATCH /v1/settings', 'protectedPaths', BAD_GLOBS),
    ...each('POST /v1/join', 'inviteCode', BAD_CODES),
    ...each('POST /v1/room', 'setupCode', BAD_CODES),
    ...each('POST /v1/members', 'name', ['', 'Sam', 'a b', 'sam_1', 'é', 'sam\n']),
    ...each('POST /v1/decide', 'callHash', [
      '',
      HASH.slice(0, -1),
      `${HASH}0`,
      HASH.replace('hmac-', ''),
      HASH.replace('0a', '0g'),
      HASH.replaceAll('0a', '0A'),
      `${HASH}\n`,
    ]),
    ...each('POST /v1/handoffs', 'commit', ['', 'abc123', 'ABCDEF1', 'abcdefg', 'abcdef1\n']),
    ...each('POST /v1/handoffs', 'worktree', [...BLANK, '.', '..', 'a/b', '/a', 'a\\b', 'a\nb']),
    ...each('POST /v1/events', `${EVENT}.data.occurredAt`, BAD_TIMES),
    ...each('POST /v1/decide', 'toolName', [...BLANK, ...BAD_LINES]),
    ...each('POST /v1/tasks', 'title', [...BLANK, ...BAD_LINES]),
    ...each('PATCH /v1/settings', 'roomName', [...BLANK, ...BAD_LINES]),
    ...each('POST /v1/sessions', 'model', [...BLANK, ...BAD_LINES]),
    ...each('POST /v1/sessions', 'branch', [...BLANK, ...BAD_LINES]),
    ...each('PUT /v1/goal', 'text', [...BLANK, 'a\u0000', 'a\u001b[1m', '\ud800']),
    ...each('POST /v1/nudges', 'text', [...BLANK, 'a\u0000', 'a\u001b[1m', '\ud800']),
    ...(['POST /v1/decisions', 'POST /v1/tasks', 'PATCH /v1/tasks/{id}'] as const).flatMap(
      (endpoint) => each(endpoint, 'text', ['a\u0000', 'a\u001b[1m', 'a\u007f', 'a\ud800b']),
    ),
    ...['done', 'remaining', 'openQuestions'].flatMap((part) =>
      each('POST /v1/handoffs', part, ['a\u0000', '\udc00']),
    ),
  ],
  'not-allowed': [
    ...each('POST /v1/decide', 'action', ['', 'delete', 'Write', 'constructor', '__proto__']),
    ['POST /v1/decide', 'destructive', 'drop-table'],
    ...each('POST /v1/decide', 'leases[0].fence', [0, -1, 1.5, Number.POSITIVE_INFINITY]),
    ...each('POST /v1/sessions', 'client', ['cli', 'dashboard', 'server', 'unknown']),
    ['POST /v1/sessions', 'channel', 'public'],
    ['POST /v1/sessions/{id}/end', 'leases', 'keep'],
    ['POST /v1/approvals/{id}/decision', 'decision', 'pending'],
    ['PATCH /v1/tasks/{id}', 'state', 'blocked'],
    ['POST /v1/handoffs', 'draftedBy', 'system'],
    ['POST /v1/handoffs', 'confirmedByMember', false],
    ['POST /v1/handoffs', 'to.client', 'cli'],
    ['POST /v1/members', 'role', 'admin'],
    ...each('POST /v1/leases', 'minutes', [0, -1, 1.5, LIMITS.leaseMinutes.max + 1]),
    ['POST /v1/leases', 'globs', []],
    ...each('PATCH /v1/members/{id}', 'caps', [-1, 0.5, LIMITS.capPerDay + 1]).map(
      ([endpoint, path, value]): Row => [
        endpoint,
        path,
        { toolCallsPerDay: value, approvalsPerDay: null },
        'caps.toolCallsPerDay',
      ],
    ),
    ...each('PATCH /v1/settings', 'retention.events.days', [0, -1, 1.5, 3_651]),
    ['PATCH /v1/settings', 'retention.events.keep', 'forever'],
    ...each('PATCH /v1/settings', 'briefTokenBudget', [199, 20_001, 200.5]),
    ['PATCH /v1/settings', 'failMode', 'open-writes'],
    ['POST /v1/room', `${RULE}.approvers`, ['owner', 'admin'], `${RULE}.approvers[1]`],
    ...each('POST /v1/events', `${EVENT}.kind`, [
      'room.created',
      'tool.decided',
      'lease.granted',
      'constructor',
      '__proto__',
      'tool.paused',
    ]),
    ...each('POST /v1/events', `${EVENT}.data.durationMs`, [-1, 0.5]),
  ],
  'too-long': (
    [
      ['POST /v1/tasks', 'title', LIMITS.title],
      ['PUT /v1/goal', 'text', LIMITS.goalText],
      ['POST /v1/decisions', 'text', LIMITS.itemText],
      ['POST /v1/tasks', 'text', LIMITS.itemText],
      ['POST /v1/handoffs', 'done', LIMITS.itemText],
      ['POST /v1/handoffs', 'remaining', LIMITS.itemText],
      ['POST /v1/handoffs', 'openQuestions', LIMITS.itemText],
      ['POST /v1/nudges', 'text', LIMITS.nudgeText],
      ['PATCH /v1/settings', 'roomName', LIMITS.roomName],
      ['POST /v1/members', 'name', LIMITS.memberName],
      ['POST /v1/decide', 'toolName', LIMITS.toolName],
      ['POST /v1/decide', 'paths[0]', LIMITS.path],
      ['POST /v1/leases', 'globs[0]', LIMITS.path],
      ['POST /v1/sessions', 'model', LIMITS.model],
      ['POST /v1/sessions', 'branch', LIMITS.branch],
      ['POST /v1/sessions', 'worktree', LIMITS.worktree],
      ['POST /v1/join', 'inviteCode', LIMITS.opaque],
      ['POST /v1/room', 'setupCode', LIMITS.opaque],
    ] as const
  )
    .map(([endpoint, path, limit]): Row => [endpoint, path, 'a'.repeat(limit + 1)])
    // The globs of one claim together (D-120, 4).
    .concat([
      ['POST /v1/leases', 'globs', [...repeat(2, 'a'.repeat(LIMITS.path)), 'b']],
      ['POST /v1/leases', 'globs', repeat(LIMITS.leaseGlobs, 'a'.repeat(41))],
    ])
    .concat(
      IN_REPO.map(([endpoint, path]) => [
        endpoint,
        path,
        [parts(LIMITS.pathParts + 1)],
        `${path}[0]`,
      ]),
      // Repeated `**` count too, and too long comes before any other problem.
      ['**/'.repeat(64).concat('a'), '/'.repeat(64), '../'.repeat(64)].map((value) => [
        'POST /v1/leases',
        'globs[0]',
        value,
      ]),
    ),
  'too-many': [
    ['POST /v1/decide', 'paths', repeat(LIMITS.paths + 1, 'a')],
    ['POST /v1/decide', 'leases', repeat(LIMITS.leaseRefs + 1, { leaseId: 'l_1', fence: 1 })],
    ['POST /v1/leases', 'globs', repeat(LIMITS.leaseGlobs + 1, 'a')],
    ['POST /v1/handoffs', 'leaseIds', repeat(LIMITS.leaseRefs + 1, 'l_1')],
    ['POST /v1/nudges/read', 'nudgeIds', repeat(LIMITS.nudgeIds + 1, 'n_1')],
    ['PATCH /v1/settings', 'protectedPaths', repeat(LIMITS.protectedPaths + 1, 'a')],
    ['POST /v1/events', 'events', repeat(LIMITS.eventsPerBatch + 1, {})],
    ['POST /v1/tasks', 'globs', repeat(LIMITS.leaseGlobs + 1, 'a')],
  ],
};

for (const [problem, rows] of Object.entries(REFUSED) as [InputProblem, Row[]][]) {
  test(`requests: refused as ${problem}`, () => {
    for (const [endpoint, path, value, field = path] of rows) {
      const result = parseRequest(endpoint, withField(EXAMPLES[endpoint].request, path, value));
      assert.deepEqual(result, refused(field, problem), `${endpoint} ${path} ${show(value)}`);
    }
  });
}

const ACCEPTED: Row[] = [
  ...IN_REPO.map(([endpoint, path]): Row => [endpoint, path, [parts(LIMITS.pathParts)]]),
  ...inList('POST /v1/decide', 'paths', [
    'app/[id]/page.tsx',
    '.github/workflows/ci.yml',
    'a b/ü.ts',
    '...',
    '-rf',
    'a'.repeat(LIMITS.path),
  ]),
  ...inList('POST /v1/leases', 'globs', ['**', '*', '**/x', 'src/**/*.ts', 'app/[id]/{a,b}.ts']),
  ['POST /v1/decide', 'leases', []],
  ['POST /v1/decide', 'paths', repeat(LIMITS.paths, 'a')],
  ['POST /v1/leases', 'globs', repeat(LIMITS.leaseGlobs, 'a')],
  // 2,048 characters together are the most, and 50 globs of 40 still fit (D-120, 4).
  ['POST /v1/leases', 'globs', repeat(2, 'a'.repeat(LIMITS.path))],
  ['POST /v1/leases', 'globs', repeat(2, '🐨'.repeat(LIMITS.path))],
  ['POST /v1/leases', 'globs', repeat(LIMITS.leaseGlobs, 'a'.repeat(40))],
  ['POST /v1/tasks', 'globs', []],
  ['POST /v1/nudges/read', 'nudgeIds', []],
  ['POST /v1/nudges/read', 'nudgeIds', repeat(LIMITS.nudgeIds, 'n_1')],
  ['POST /v1/events', 'events', []],
  ['POST /v1/room', `${RULE}.approvers`, []],
  // Text is counted in characters, not in UTF-16 units.
  ['POST /v1/tasks', 'title', '🐨'.repeat(LIMITS.title)],
  ['POST /v1/decisions', 'text', '🐨'.repeat(LIMITS.itemText)],
  ['POST /v1/decisions', 'text', ''],
  ['POST /v1/tasks', 'text', 'one\n\ttwo'],
  ...['done', 'remaining', 'openQuestions'].flatMap((part) =>
    each('POST /v1/handoffs', part, ['', 'one\n\ttwo']),
  ),
  ...each('POST /v1/handoffs', 'commit', ['abcdef1', 'a'.repeat(64)]),
  ...each('POST /v1/join', 'inviteCode', ['aZ09_-.~', 'a'.repeat(LIMITS.opaque)]),
  ...each('POST /v1/decide', 'callId', ['a', 'aZ09_-', 'a'.repeat(64)]),
  ['POST /v1/members', 'name', 'a'.repeat(LIMITS.memberName)],
  ['POST /v1/members', 'caps', { toolCallsPerDay: LIMITS.capPerDay, approvalsPerDay: null }],
  ...each('POST /v1/leases', 'minutes', [1, LIMITS.leaseMinutes.max]),
  ['POST /v1/members', 'caps', { toolCallsPerDay: 0, approvalsPerDay: 0 }],
  ['POST /v1/decide', 'leases[0].fence', 1],
  ...(['PUT /v1/goal', 'POST /v1/nudges'] as const).flatMap((endpoint) =>
    each(endpoint, 'text', ['one\n\ttwo', 'one\r\ntwo']),
  ),
  ...each('PATCH /v1/settings', 'retention.events.days', [1, 3_650]),
  ...each('PATCH /v1/settings', 'briefTokenBudget', [200, 20_000]),
  ['POST /v1/events', `${EVENT}.data.occurredAt`, '2028-02-29T23:59:59.999Z'],
  ...each('POST /v1/events', `${EVENT}.data.durationMs`, [0, 'unknown']),
  ['POST /v1/events', `${EVENT}.correlationId`, 'unknown'],
  ['POST /v1/sessions', 'channel', 'private'],
  ['POST /v1/leases/{id}/break', 'approvalId', 'a_1'],
];

test('requests: values at the edge of a rule are accepted unchanged', () => {
  for (const [endpoint, path, value] of ACCEPTED) {
    const body = withField(EXAMPLES[endpoint].request, path, value);
    const label = `${endpoint} ${path} ${show(value)}`;
    assert.deepEqual(parseRequest(endpoint, body), { ok: true, value: body }, label);
  }
});

test('a patch may be empty, but a setting it sends must be whole', () => {
  for (const endpoint of ['PATCH /v1/settings', 'PATCH /v1/members/{id}'] as const) {
    assert.deepEqual(parseRequest(endpoint, {}), { ok: true, value: {} });
  }
  assert.deepEqual(
    parseRequest('PATCH /v1/settings', { retention: { events: { keep: 'until-deleted' } } }),
    refused('retention.content', 'missing'),
  );
  assert.deepEqual(
    parseRequest('PATCH /v1/members/{id}', { caps: { toolCallsPerDay: 1 } }),
    refused('caps.approvalsPerDay', 'missing'),
  );
});

test('retention that is kept until deleted has no number of days', () => {
  assert.deepEqual(
    parseRequest('PATCH /v1/settings', {
      retention: {
        events: { keep: 'until-deleted', days: 5 },
        content: { keep: 'until-deleted' },
      },
    }),
    refused('retention.events.days', 'unknown-field'),
  );
});

test('a glob with a secret in it is refused everywhere, but a path is not', () => {
  const secret = `${'gh'}p_${'aB3dE6gH9'.repeat(4)}`;
  const rows: [Endpoint, string][] = [
    ['POST /v1/leases', 'globs'],
    ['POST /v1/tasks', 'globs'],
    ['PATCH /v1/tasks/{id}', 'globs'],
    ['POST /v1/room', 'settings.protectedPaths'],
    ['PATCH /v1/settings', 'protectedPaths'],
  ];
  for (const [endpoint, path] of rows) {
    const { request } = EXAMPLES[endpoint];
    for (const glob of [secret, `src/${secret}/**`, `config/token=${secret}`]) {
      const result = parseRequest(endpoint, withField(request, path, ['src/**', glob]));
      assert.deepEqual(result, refused(`${path}[1]`, 'bad-format'), endpoint);
    }
    const plain = ['**/*token*', '**/.env', 'src/password-reset/**', 'secrets/*.pem'];
    assert.ok(parseRequest(endpoint, withField(request, path, plain)).ok, endpoint);
  }
  const { request } = EXAMPLES['POST /v1/decide'];
  assert.ok(parseRequest('POST /v1/decide', withField(request, 'paths', [`src/${secret}`])).ok);
});

test('an id that looks like a secret is refused in a body, a path and a header', () => {
  const secret = `${'gh'}p_${'aB3dE6gH9'.repeat(4)}`;
  const rows: [Endpoint, string][] = [
    ['POST /v1/sessions', 'sessionId'],
    ['POST /v1/sessions/{id}/subagents', 'subagentId'],
    ['POST /v1/decide', 'callId'],
  ];
  for (const [endpoint, path] of rows) {
    const { request } = EXAMPLES[endpoint];
    const result = parseRequest(endpoint, withField(request, path, secret));
    assert.deepEqual(result, refused(path, 'bad-format'), endpoint);
    for (const plain of ['toolu_01aB3dE6gH9', '0b9c1f7e-3a52-4c1d-9e8f-6a7b8c9d0e1f']) {
      assert.ok(parseRequest(endpoint, withField(request, path, plain)).ok, endpoint);
    }
  }
  assert.deepEqual(parseId('id', secret), refused('id', 'bad-format'));
});

test('over-long ids and commits, and repeated roles, are refused', () => {
  const roles = ['owner', 'operator', 'owner'];
  const rows: [Endpoint, string, unknown, InputProblem, string?][] = [
    ['POST /v1/decide', 'callId', 'a'.repeat(65), 'too-long'],
    ['POST /v1/handoffs', 'commit', 'a'.repeat(65), 'too-long'],
    ['POST /v1/tasks', 'title', '\n'.repeat(LIMITS.title + 1), 'too-long'],
    ['POST /v1/room', `${RULE}.approvers`, roles, 'not-allowed', `${RULE}.approvers[2]`],
    ['POST /v1/room', `${RULE}.requiredFor`, roles, 'not-allowed', `${RULE}.requiredFor[2]`],
  ];
  for (const [endpoint, path, value, problem, field = path] of rows) {
    const result = parseRequest(endpoint, withField(EXAMPLES[endpoint].request, path, value));
    assert.deepEqual(result, refused(field, problem), path);
  }
});

test('the first problem wins: unknown fields, then declared order, then rules across fields', () => {
  const decide = EXAMPLES['POST /v1/decide'].request;
  const rows: [Endpoint, unknown, string | null, InputProblem][] = [
    ['POST /v1/join', { zulu: 1, alpha: 1 }, 'zulu', 'unknown-field'],
    ['POST /v1/tasks', { globs: 5, text: 5, title: 5 }, 'title', 'wrong-type'],
    ['POST /v1/tasks', { globs: 5, title: 'a', extra: 5 }, 'extra', 'unknown-field'],
    ['POST /v1/decide', { ...decide, paths: null, leases: 5 }, 'leases', 'wrong-type'],
    ['POST /v1/decide', { ...decide, paths: ['a', '', '/'] }, 'paths[1]', 'bad-format'],
    ['POST /v1/handoffs', { to: { extra: 1 }, extra: 1 }, 'extra', 'unknown-field'],
    ['POST /v1/handoffs', { to: { client: 'cli' }, done: 5 }, 'to.memberId', 'missing'],
  ];
  for (const [endpoint, body, field, problem] of rows) {
    assert.deepEqual(parseRequest(endpoint, body), refused(field, problem), show(body));
  }
});

test('an unknown field is named only when its name is safe to repeat', () => {
  const longest = 'a'.repeat(64);
  for (const name of ['a', 'aZ09_-', longest, 'constructor', 'toString', '__proto__']) {
    const body: unknown = JSON.parse(`{"inviteCode":"a",${JSON.stringify(name)}:{}}`);
    assert.deepEqual(parseRequest('POST /v1/join', body), refused(name, 'unknown-field'));
  }
  for (const name of ['', 'a b', 'a.b', 'a[0]', 'é', 'a\n', '$(x)', `${longest}a`]) {
    const body = { inviteCode: 'a', [name]: 1 };
    assert.deepEqual(parseRequest('POST /v1/join', body), refused(null, 'unknown-field'), name);
  }
  const nested = withField(EXAMPLES['POST /v1/handoffs'].request, 'to', { 'a b': 1 });
  assert.deepEqual(parseRequest('POST /v1/handoffs', nested), refused(null, 'unknown-field'));
});

test('huge and deeply nested input is refused quickly and without throwing', () => {
  const deep = (depth: number): unknown => JSON.parse('['.repeat(depth) + ']'.repeat(depth));
  const huge = repeat(1_000_000, '/');
  const started = performance.now();
  const rows: [Endpoint, unknown, string | null, InputProblem][] = [
    ['PUT /v1/goal', deep(100_000), null, 'wrong-type'],
    ['PUT /v1/goal', { text: deep(100_000) }, 'text', 'wrong-type'],
    ['PUT /v1/goal', { text: 'a', extra: deep(100_000) }, 'extra', 'unknown-field'],
    ['PUT /v1/goal', { text: 'a'.repeat(10_000_000) }, 'text', 'too-long'],
    ['POST /v1/leases', { globs: huge }, 'globs', 'too-many'],
    ['POST /v1/events', { events: huge }, 'events', 'too-many'],
  ];
  for (const [endpoint, body, field, problem] of rows) {
    assert.deepEqual(parseRequest(endpoint, body), refused(field, problem));
  }
  assert.ok(performance.now() - started < 2_000);
});

test('decide: only a write has to name its paths', () => {
  const body = { ...EXAMPLES['POST /v1/decide'].request, paths: null };
  assert.deepEqual(parseRequest('POST /v1/decide', body), refused('paths', 'not-allowed'));
  for (const action of ['read', 'execute'] as const) {
    const value = { ...body, action };
    assert.deepEqual(parseRequest('POST /v1/decide', value), { ok: true, value });
  }
});

test('decide: a write with no paths has to be outside the repository', () => {
  const { request } = EXAMPLES['POST /v1/decide'];
  const parse = (over: object) => parseRequest('POST /v1/decide', { ...request, ...over });
  const none = { paths: [], outsideRepo: false };
  assert.deepEqual(parse(none), refused('paths', 'not-allowed'));
  // Paths that are unknown stay refused, wherever they are.
  assert.deepEqual(parse({ paths: null, outsideRepo: true }), refused('paths', 'not-allowed'));
  for (const over of [
    { ...none, outsideRepo: true },
    { ...none, action: 'read' },
    { ...none, action: 'execute' },
  ]) {
    assert.deepEqual(parse(over), { ok: true, value: { ...request, ...over } });
  }
});

test('approvals: exactly one of callId and subject, for a lease break or a role change', () => {
  const leaseBreak = { actionClass: 'lease-break', leaseId: 'l_1' };
  const roleChange = { actionClass: 'role-change', memberId: 'm_sam', role: 'operator' };
  for (const subject of [leaseBreak, roleChange]) {
    const value = { subject };
    assert.deepEqual(parseRequest('POST /v1/approvals', value), { ok: true, value });
  }
  const rows: [unknown, string, InputProblem][] = [
    [{}, 'callId', 'missing'],
    [{ callId: 'call_1', subject: leaseBreak }, 'subject', 'not-allowed'],
    [{ subject: {} }, 'subject.actionClass', 'missing'],
    [{ subject: null }, 'subject', 'wrong-type'],
    [{ subject: { actionClass: 'destructive' } }, 'subject.actionClass', 'not-allowed'],
    [
      { subject: { actionClass: 'protected-path', paths: ['a'] } },
      'subject.actionClass',
      'not-allowed',
    ],
    [{ subject: { actionClass: 'lease-break' } }, 'subject.leaseId', 'missing'],
    [{ subject: { ...leaseBreak, role: 'owner' } }, 'subject.role', 'unknown-field'],
    [{ subject: { ...roleChange, role: 'admin' } }, 'subject.role', 'not-allowed'],
    // An approval has no free text, so no tool input can end up in it.
    [{ callId: 'call_1', reason: 'x' }, 'reason', 'unknown-field'],
    [{ subject: leaseBreak, reason: 'x' }, 'reason', 'unknown-field'],
    [{ subject: { ...leaseBreak, reason: 'x' } }, 'subject.reason', 'unknown-field'],
    [{ subject: { ...roleChange, reason: 'x' } }, 'subject.reason', 'unknown-field'],
  ];
  for (const [body, field, problem] of rows) {
    assert.deepEqual(parseRequest('POST /v1/approvals', body), refused(field, problem), show(body));
  }
});

const outcome = {
  callId: 'call_1',
  toolName: 'Bash',
  paths: null,
  durationMs: 'unknown',
  offline: true,
  occurredAt: '2027-03-04T12:31:00.000Z',
};
const EVENT_DATA: Record<ReportableKind, object> = {
  'prompt.submitted': { promptHash: HASH, characters: 12 },
  'turn.ended': {},
  'tool.completed': outcome,
  'tool.failed': outcome,
  'subagent.ended': { sessionId: 's_1', subagentId: 'sa_1' },
};
const eventOf = (kind: ReportableKind, data: unknown = EVENT_DATA[kind]) => ({
  clientEventId: 'ce_1',
  kind,
  data,
  subagentId: null,
  correlationId: 'unknown',
  causationId: null,
  model: 'unknown',
});

for (const kind of REPORTABLE_KINDS) {
  test(`events: the data of ${kind} is exactly that of its kind`, () => {
    const parse = (data: unknown) =>
      parseRequest('POST /v1/events', { events: [eventOf('turn.ended'), eventOf(kind, data)] });
    const data = EVENT_DATA[kind];
    assert.deepEqual(parse(data), {
      ok: true,
      value: { events: [eventOf('turn.ended'), eventOf(kind)] },
    });
    // Tool input, and prompt text, are exactly what must not get in.
    for (const extra of ['prompt', 'input']) {
      assert.deepEqual(
        parse({ ...data, [extra]: 'text' }),
        refused(`events[1].data.${extra}`, 'unknown-field'),
      );
    }
    for (const field of Object.keys(data)) {
      assert.deepEqual(
        parse(withoutField(data, field)),
        refused(`events[1].data.${field}`, 'missing'),
      );
    }
  });
}

test('queries: what each parameter takes', () => {
  const accepted: [Endpoint, string, unknown][] = [
    ['GET /v1/events', '', {}],
    ['GET /v1/events', 'after=e_1&limit=100', { after: 'e_1', limit: 100 }],
    ['GET /v1/events', 'order=oldest', null],
    ['GET /v1/events', 'order=newest&after=e_1', null],
    ['GET /v1/approvals', 'state=used&actionClass=role-change&cursor=aZ0_-.~&limit=1', null],
    ['GET /v1/brief', 'budget=200&since=b_4', { budget: 200, since: 'b_4' }],
    ['GET /v1/tasks', 'state=in-progress&assigneeId=m_1', null],
    ['GET /v1/tasks', 'branch=booking-endpoint', null],
    ['GET /v1/tasks', 'branch=fix%2Fa%20b%2B%C3%BC', { branch: 'fix/a b+ü' }],
    ['GET /v1/handoffs', 'to=me&state=accepted', null],
    ['GET /v1/nudges', 'unread=false', { unread: false }],
    ['GET /v1/decisions', 'cursor=c_1', null],
  ];
  for (const [endpoint, query, value] of accepted) {
    const params = new URLSearchParams(query);
    const expected =
      value ??
      Object.fromEntries([...params].map(([key, text]) => [key, key === 'limit' ? +text : text]));
    assert.deepEqual(parseQuery(endpoint, params), { ok: true, value: expected }, query);
  }
  const rows: [Endpoint, string, string | null, InputProblem][] = [
    ...['', '0', '-1', '+1', '05', '1.5', '1e1', '0x5', '%201', '1%20', 'five', '١'].map(
      (text): [Endpoint, string, string, InputProblem] => [
        'GET /v1/tasks',
        `limit=${text}`,
        'limit',
        'bad-format',
      ],
    ),
    ['GET /v1/tasks', 'limit=101', 'limit', 'not-allowed'],
    ['GET /v1/tasks', `limit=${'9'.repeat(400)}`, 'limit', 'not-allowed'],
    ['GET /v1/brief', 'budget=199', 'budget', 'not-allowed'],
    ['GET /v1/brief', 'budget=20001', 'budget', 'not-allowed'],
    ['GET /v1/brief', 'since=a%20b', 'since', 'bad-format'],
    ['GET /v1/brief', `since=${'a'.repeat(257)}`, 'since', 'too-long'],
    ['GET /v1/decisions', 'cursor=', 'cursor', 'bad-format'],
    ['GET /v1/events', 'after=a.b', 'after', 'bad-format'],
    ['GET /v1/events', 'order=up', 'order', 'not-allowed'],
    ['GET /v1/events', 'order=newest&order=newest', 'order', 'not-allowed'],
    ['GET /v1/tasks', 'order=newest', 'order', 'unknown-field'],
    ...['', '1', 'TRUE', 'yes'].map((text): [Endpoint, string, string, InputProblem] => [
      'GET /v1/nudges',
      `unread=${text}`,
      'unread',
      'bad-format',
    ]),
    ['GET /v1/handoffs', 'to=m_sam', 'to', 'not-allowed'],
    ['GET /v1/tasks', 'state=pending', 'state', 'not-allowed'],
    ['GET /v1/tasks', 'branch=', 'branch', 'bad-format'],
    ['GET /v1/tasks', `branch=${'a'.repeat(256)}`, 'branch', 'too-long'],
    ['GET /v1/tasks', 'branch=a%0Ab', 'branch', 'bad-format'],
    ['GET /v1/tasks', 'branch=a&branch=b', 'branch', 'not-allowed'],
    ['GET /v1/approvals', 'actionClass=constructor', 'actionClass', 'not-allowed'],
    ['GET /v1/tasks', 'limit=1&limit=1', 'limit', 'not-allowed'],
    ['GET /v1/tasks', 'unread=true', 'unread', 'unknown-field'],
    ['GET /v1/tasks', '__proto__=1', '__proto__', 'unknown-field'],
    ['GET /v1/tasks', 'a%20b=1', null, 'unknown-field'],
    ['GET /v1/tasks', 'limit=0&extra=1', 'extra', 'unknown-field'],
  ];
  for (const [endpoint, query, field, problem] of rows) {
    const result = parseQuery(endpoint, new URLSearchParams(query));
    assert.deepEqual(result, refused(field, problem), `${endpoint}?${query.slice(0, 40)}`);
  }
  const hidden = parseQuery('GET /v1/tasks', [['state', CANARY]]);
  assert.ok(!JSON.stringify(hidden).includes(CANARY));
});

test('queries: an endpoint without one refuses every parameter', () => {
  for (const endpoint of endpoints.filter((name) => !withQuery.includes(name))) {
    assert.deepEqual(parseQuery(endpoint, []), { ok: true, value: null }, endpoint);
    assert.deepEqual(parseQuery(endpoint, [['limit', '1']]), refused('limit', 'unknown-field'));
  }
});

test('a path id is checked like any other id', () => {
  for (const id of ['a', 'aZ09_-', 'a'.repeat(64)]) {
    assert.deepEqual(parseId('id', id), { ok: true, value: id });
  }
  for (const id of BAD_IDS) assert.deepEqual(parseId('id', id), refused('id', 'bad-format'), id);
  for (const id of [null, 5, {}, ['a']]) {
    assert.deepEqual(parseId('id', id), refused('id', 'wrong-type'), show(id));
  }
  assert.deepEqual(parseId('id', undefined), refused('id', 'missing'));
  assert.deepEqual(parseId('id', 'a'.repeat(65)), refused('id', 'too-long'));
});

const person = { 'koala-version': '1.0', 'koala-client': 'cli' };
const NOBODY = {
  version: '1.0',
  client: 'cli',
  sessionId: null,
  subagentId: null,
  correlationId: 'unknown',
  causationId: null,
  model: 'unknown',
};

test('headers: what is missing is null or an explicit unknown', () => {
  assert.deepEqual(parseHeaders(person), { ok: true, value: NOBODY });
  assert.deepEqual(parseHeaders({ ...person, 'koala-session': undefined, 'x-other': '\u0000' }), {
    ok: true,
    value: NOBODY,
  });
  const headers = deepFreeze({
    'koala-version': API_VERSION,
    'koala-client': 'codex',
    'koala-session': 's_1',
    'koala-subagent': 'sa_1',
    'koala-correlation': 'c_1',
    'koala-causation': 'e_1',
    'koala-model': 'example model 1',
  });
  assert.deepEqual(parseHeaders(headers), {
    ok: true,
    value: {
      version: API_VERSION,
      client: 'codex',
      sessionId: 's_1',
      subagentId: 'sa_1',
      correlationId: 'c_1',
      causationId: 'e_1',
      model: 'example model 1',
    },
  });
});

test('headers: the version decides first, and names the older side', () => {
  const [major = 0, minor = 0] = API_VERSION.split('.').map(Number);
  const mismatch = (requestVersion: string | null, upgrade: 'client' | 'server') => ({
    ok: false,
    code: 'versionMismatch',
    params: { serverVersion: API_VERSION, requestVersion, upgrade },
  });
  for (let older = 0; older <= minor; older += 1) {
    const version = `${major}.${older}`;
    const value = { ...NOBODY, version };
    assert.deepEqual(parseHeaders({ ...person, 'koala-version': version }), { ok: true, value });
  }
  const rows: [string, 'client' | 'server'][] = [
    [`${major}.${minor + 1}`, 'server'],
    [`${major}.999999`, 'server'],
    [`${major + 1}.0`, 'server'],
    [`${major - 1}.999999`, 'client'],
  ];
  for (const [version, upgrade] of rows) {
    // The other headers are wrong too, and that must not matter.
    assert.deepEqual(parseHeaders({ 'koala-version': version }), mismatch(version, upgrade));
  }
  const malformed = [undefined, '', '1', '1.', '.1', '1.0.0', 'v1.0', '01.0', '1.00', '-1.0'];
  malformed.push(' 1.0', '1.0 ', '1.0\n', '1.0, 1.0', '1.1000000', '1,0', '١.0', CANARY);
  for (const version of malformed) {
    const result = parseHeaders({ 'koala-version': version });
    assert.deepEqual(result, mismatch(null, 'client'), show(version));
  }
});

test('headers: a bad value is refused by its header name and never repeated', () => {
  const rows: [string, string | undefined, string, InputProblem][] = [
    ['koala-client', undefined, HEADERS.client, 'missing'],
    ...['server', 'vim', 'CLI', '', 'constructor', CANARY].map(
      (client): [string, string, string, InputProblem] => [
        'koala-client',
        client,
        HEADERS.client,
        'not-allowed',
      ],
    ),
    ...(['session', 'subagent', 'correlation', 'causation'] as const).flatMap((name) =>
      ['', 'a b', `${CANARY}.1`, 'a, b'].map((id): [string, string, string, InputProblem] => [
        `koala-${name}`,
        id,
        HEADERS[name],
        'bad-format',
      ]),
    ),
    ['koala-model', `${CANARY}\u0007`, HEADERS.model, 'bad-format'],
    ['koala-model', 'a'.repeat(LIMITS.model + 1), HEADERS.model, 'too-long'],
  ];
  for (const [name, value, field, problem] of rows) {
    const result = parseHeaders({ ...person, [name]: value });
    assert.deepEqual(result, refused(field, problem), `${name}: ${show(value)}`);
  }
  assert.deepEqual(
    parseHeaders({ 'koala-session': 'a b', 'koala-version': '1.0' }),
    refused(HEADERS.client, 'missing'),
  );
});

test('headers: authorization is never read', () => {
  const headers = Object.defineProperty({ ...person }, 'authorization', {
    enumerable: true,
    get: () => assert.fail('authorization was read'),
  });
  assert.deepEqual(parseHeaders(headers), { ok: true, value: NOBODY });
});

// KC-108: a secret sent as a field name, and input that throws when it is read.

test('an unknown field whose name is a secret is refused without naming it', () => {
  const names = Object.values(SECRETS).filter((secret) => /^[\w-]{1,64}$/.test(secret));
  assert.ok(names.length > 10);
  names.push(`x-${roomToken()}`);
  const handoff = EXAMPLES['POST /v1/handoffs'].request;
  for (const name of names) {
    const results = [
      parseRequest('POST /v1/join', { inviteCode: 'a', [name]: 1 }),
      parseRequest('POST /v1/join', { [name]: 1 }),
      parseRequest('POST /v1/handoffs', withField(handoff, `to.${name}`, 1)),
      parseRequest('POST /v1/events', { events: [{ kind: 'turn.ended', [name]: 1 }] }),
      parseRequest('POST /v1/members/{id}/revoke', { [name]: 1 }),
      parseQuery('GET /v1/tasks', [[name, '1']]),
      parseQuery('GET /v1/status', [[name, '1']]),
    ];
    for (const result of results) {
      assert.deepEqual(result, refused(null, 'unknown-field'), name);
      assert.ok(!result.ok);
      assert.deepEqual(describeFailure(result), {
        message: 'The request has a field the room server does not know.',
        next: 'Check the spelling, or run `koala doctor` to compare versions.',
      });
    }
  }
});

test('an unknown field that only sounds like a secret is still named', () => {
  for (const name of ['password', 'token', 'api-key', 'secret_1', '--password', 'cookie', 'hf_a']) {
    const body = { inviteCode: 'a', [name]: 1 };
    assert.deepEqual(parseRequest('POST /v1/join', body), refused(name, 'unknown-field'));
    assert.deepEqual(parseQuery('GET /v1/tasks', [[name, '1']]), refused(name, 'unknown-field'));
  }
});

test('input that throws when it is read is refused, not thrown', () => {
  const fail = (): never => {
    throw new Error(CANARY);
  };
  const getter = (name: string) =>
    Object.defineProperty({}, name, { enumerable: true, get: fail }) as Record<string, never>;
  const revoked = (target: object): unknown => {
    const { proxy, revoke } = Proxy.revocable(target, {});
    revoke();
    return proxy;
  };
  const traps: [string, unknown][] = [
    ['ownKeys', new Proxy({}, { ownKeys: fail })],
    ['descriptor', new Proxy({ a: 1 }, { getOwnPropertyDescriptor: fail })],
    ['get', new Proxy({ a: 1 }, { get: fail })],
    ['revoked object', revoked({})],
    ['revoked list', revoked([])],
  ];
  const list = new Proxy(['a'], { get: fail });
  const handoff = EXAMPLES['POST /v1/handoffs'].request;
  const rows: [string, () => ReturnType<typeof parseRequest | typeof parseQuery>][] = [
    ...traps.flatMap(([label, body]): typeof rows => [
      [`${label}, at the top`, () => parseRequest('PUT /v1/goal', body)],
      [`${label}, nested`, () => parseRequest('POST /v1/handoffs', { ...handoff, to: body })],
      [`${label}, in a list`, () => parseRequest('POST /v1/events', { events: [body] })],
    ]),
    ['getter, at the top', () => parseRequest('PUT /v1/goal', getter('text'))],
    ['getter, nested', () => parseRequest('POST /v1/handoffs', { ...handoff, to: getter('a') })],
    ['list, nested', () => parseRequest('POST /v1/leases', { globs: list })],
    ['query', () => parseQuery('GET /v1/tasks', { [Symbol.iterator]: fail })],
    ['query entry', () => parseQuery('GET /v1/tasks', [new Proxy(['a', 'b'], { get: fail })])],
  ];
  for (const [label, parse] of rows) {
    let result: ReturnType<typeof parse> | undefined;
    assert.doesNotThrow(() => {
      result = parse();
    }, label);
    assert.ok(result !== undefined && !result.ok, label);
    assert.equal(result.code, 'invalidInput', label);
    assert.ok(!JSON.stringify(result).includes(CANARY), label);
  }
  for (const headers of [getter('koala-version'), new Proxy({}, { get: fail })]) {
    const result = parseHeaders(headers);
    assert.ok(!result.ok);
    assert.equal(result.code, 'invalidInput');
  }
  const late = Object.defineProperty({ ...person }, 'koala-model', { get: fail });
  const result = parseHeaders(late);
  assert.ok(!result.ok);
  assert.equal(result.code, 'invalidInput');
});
