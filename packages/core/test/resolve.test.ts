/** KC-102. Who is acting: a person, their agent session, or a sub-agent. Never a guess. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type ActorClaim,
  type ErrorParams,
  type KnownSession,
  type KnownSubagent,
  LIMITS,
  resolveActor,
  SUBAGENT_HOP_LIMIT,
} from '../src/index.ts';

type Reason = ErrorParams['principalUnresolved']['reason'];
type Known = Parameters<typeof resolveActor>[1];

const session = (sessionId: string, over: Partial<KnownSession> = {}): KnownSession => ({
  sessionId,
  client: 'claude-code',
  memberId: 'm_sam',
  ended: false,
  ...over,
});

const subagent = (
  subagentId: string,
  parentSubagentId: string | null = null,
  sessionId = 's_1',
): KnownSubagent => ({ subagentId, sessionId, parentSubagentId });

/** `first` was started by the next one, and so on. The session started the last. */
const chain = (length: number, last: string | null = null): KnownSubagent[] =>
  Array.from({ length }, (_, i) => subagent(`c_${i + 1}`, i + 1 < length ? `c_${i + 2}` : last));

const SESSIONS = [
  session('s_1'),
  session('s_codex', { client: 'codex' }),
  session('s_ended', { ended: true }),
  session('s_lee', { memberId: 'm_lee' }),
  session('s_lee_ended', { memberId: 'm_lee', ended: true }),
  session('__proto__'),
];

const known = (subagents: KnownSubagent[] = [], sessions = SESSIONS): Known => ({
  sessions: new Map(sessions.map((s) => [s.sessionId, s])),
  subagents: new Map(subagents.map((s) => [s.subagentId, s])),
});

const claim = (sessionId: string | null, subagentId: string | null = null): ActorClaim => ({
  memberId: 'm_sam',
  sessionId,
  subagentId,
});

const refused = (reason: Reason) => ({
  ok: false,
  code: 'principalUnresolved',
  params: { reason },
});

const acting = (principal: string, sessionId: string | null) => ({
  ok: true,
  value: { principal, onBehalfOf: 'human:m_sam', memberId: 'm_sam', sessionId },
});

const NESTED = [
  subagent('sa_1'),
  subagent('sa_2', 'sa_1'),
  subagent('sa_codex', null, 's_codex'),
  subagent('sa_ended', null, 's_ended'),
  subagent('constructor'),
  subagent('__proto__', 'constructor'),
];

for (const [name, who, subagents, principal, allowEnded] of [
  ['a person', claim(null), [], 'human:m_sam', false],
  ['a session', claim('s_1'), [], 'agent:claude-code:s_1', false],
  ['a session of the other client', claim('s_codex'), [], 'agent:codex:s_codex', false],
  ['a session named __proto__', claim('__proto__'), [], 'agent:claude-code:__proto__', false],
  ['a sub-agent', claim('s_1', 'sa_1'), NESTED, 'subagent:claude-code:sa_1', false],
  ['a nested sub-agent', claim('s_1', 'sa_2'), NESTED, 'subagent:claude-code:sa_2', false],
  ['a codex sub-agent', claim('s_codex', 'sa_codex'), NESTED, 'subagent:codex:sa_codex', false],
  [
    'sub-agents named like object members',
    claim('s_1', '__proto__'),
    NESTED,
    'subagent:claude-code:__proto__',
    false,
  ],
  ['a chain at the limit', claim('s_1', 'c_1'), chain(8), 'subagent:claude-code:c_1', false],
  ['a live session, ended allowed', claim('s_1'), [], 'agent:claude-code:s_1', true],
  ['an ended session, when allowed', claim('s_ended'), [], 'agent:claude-code:s_ended', true],
  [
    'a sub-agent of an ended session, when allowed',
    claim('s_ended', 'sa_ended'),
    NESTED,
    'subagent:claude-code:sa_ended',
    true,
  ],
] as const) {
  test(`resolves ${name}`, () => {
    assert.deepEqual(
      resolveActor(who, known([...subagents]), { allowEnded }),
      acting(principal, who.sessionId),
    );
  });
}

for (const [name, who, subagents, reason] of [
  ['a sub-agent without a session', claim(null, 'sa_1'), NESTED, 'unknown-session'],
  ['an unknown session', claim('s_none'), [], 'unknown-session'],
  ['an empty session id', claim(''), [], 'unknown-session'],
  ['a session named constructor', claim('constructor'), [], 'unknown-session'],
  ['an unknown session before its sub-agent', claim('s_none', 'sa_none'), [], 'unknown-session'],
  ["another member's session", claim('s_lee'), [], 'unknown-session'],
  ["another member's ended session", claim('s_lee_ended'), [], 'unknown-session'],
  ['an ended session', claim('s_ended'), [], 'session-ended'],
  ['an ended session before its sub-agent', claim('s_ended', 'sa_none'), [], 'session-ended'],
  ['an unknown sub-agent', claim('s_1', 'sa_none'), NESTED, 'unknown-subagent'],
  ['an empty sub-agent id', claim('s_1', ''), NESTED, 'unknown-subagent'],
  ['an unknown sub-agent named toString', claim('s_1', 'toString'), NESTED, 'unknown-subagent'],
  ["another session's sub-agent", claim('s_1', 'sa_codex'), NESTED, 'unknown-subagent'],
  ['an unknown parent', claim('s_1', 'c_1'), chain(3, 'sa_none'), 'unknown-subagent'],
  [
    "another session's parent",
    claim('s_1', 'c_1'),
    [...chain(2, 'sa_codex'), ...NESTED],
    'unknown-subagent',
  ],
  ['its own parent', claim('s_1', 'c_1'), chain(1, 'c_1'), 'cycle'],
  ['a cycle of two', claim('s_1', 'c_1'), chain(2, 'c_1'), 'cycle'],
  ['a cycle that leaves out the start', claim('s_1', 'c_1'), chain(4, 'c_3'), 'cycle'],
  ['a cycle as long as the limit', claim('s_1', 'c_1'), chain(8, 'c_1'), 'cycle'],
  // The last hop that counts is the only one left to notice it.
  ['its own parent at the limit', claim('s_1', 'c_1'), chain(8, 'c_8'), 'cycle'],
  ['its own parent past the limit', claim('s_1', 'c_1'), chain(9, 'c_9'), 'too-deep'],
  ['a cycle longer than the limit', claim('s_1', 'c_1'), chain(9, 'c_1'), 'too-deep'],
  ['a chain one over the limit', claim('s_1', 'c_1'), chain(9), 'too-deep'],
  ['an unknown parent past the limit', claim('s_1', 'c_1'), chain(8, 'sa_none'), 'too-deep'],
  ['a very long chain', claim('s_1', 'c_1'), chain(20_000), 'too-deep'],
] as const) {
  test(`refuses ${name}: ${reason}`, () => {
    assert.deepEqual(resolveActor(who, known([...subagents])), refused(reason));
  });
}

test('the hop limit is 8', () => {
  assert.equal(SUBAGENT_HOP_LIMIT, 8);
});

test('the hop limit is the one in LIMITS', () => {
  assert.equal(SUBAGENT_HOP_LIMIT, LIMITS.subagentHops);
});

const missing = undefined as unknown as string;
for (const [name, who, reason] of [
  ['session', claim(missing), 'unknown-session'],
  ['session of a sub-agent', claim(missing, 'sa_1'), 'unknown-session'],
  ['sub-agent', { ...claim('s_1'), subagentId: missing }, 'unknown-subagent'],
  ['member', { ...claim(null), memberId: missing }, 'unknown-session'],
  ["session's member", { ...claim('s_1'), memberId: missing }, 'unknown-session'],
  // Two unknown members are not the same member.
  ['member on both sides', { ...claim('s_nobody'), memberId: missing }, 'unknown-session'],
  [
    'member, session and sub-agent',
    { memberId: missing, sessionId: missing, subagentId: missing },
    'unknown-session',
  ],
] as const) {
  test(`refuses an undefined ${name}: ${reason}`, () => {
    const facts = known(NESTED, [...SESSIONS, session('s_nobody', { memberId: missing })]);
    for (const allowEnded of [false, true]) {
      assert.deepEqual(resolveActor(who, facts, { allowEnded }), refused(reason));
    }
  });
}

test('allowing ended sessions relaxes nothing else', () => {
  const allow = { allowEnded: true };
  for (const [who, reason] of [
    [claim('s_none'), 'unknown-session'],
    [claim('s_lee'), 'unknown-session'],
    [claim('s_lee_ended'), 'unknown-session'],
    [claim('s_ended', 'sa_none'), 'unknown-subagent'],
    [claim('s_ended', 'sa_1'), 'unknown-subagent'],
  ] as const) {
    assert.deepEqual(resolveActor(who, known(NESTED), allow), refused(reason));
  }
  assert.deepEqual(
    resolveActor(claim('s_ended'), known(), { allowEnded: false }),
    refused('session-ended'),
  );
});

test("a record filed under another record's id is unknown", () => {
  const mislabelled: Known = {
    sessions: new Map([
      ['s_1', session('s_1')],
      ['s_2', session('s_1')],
    ]),
    subagents: new Map([
      ['sa_1', subagent('sa_other')],
      ['sa_2', subagent('sa_2', 'sa_1')],
    ]),
  };
  assert.deepEqual(resolveActor(claim('s_2'), mislabelled), refused('unknown-session'));
  for (const id of ['sa_1', 'sa_2']) {
    assert.deepEqual(resolveActor(claim('s_1', id), mislabelled), refused('unknown-subagent'));
  }
});

test('the same facts give the same answer, whatever their order, and are left unchanged', () => {
  for (const [who, subagents] of [
    [claim('s_1', 'sa_2'), NESTED],
    [claim('s_1', 'c_1'), chain(4, 'c_3')],
    [claim('s_1', 'c_1'), chain(9)],
  ] as const) {
    const facts = known([...subagents]);
    const before = structuredClone({ who, facts });
    for (const record of [who, ...facts.sessions.values(), ...facts.subagents.values()]) {
      Object.freeze(record);
    }
    const first = resolveActor(who, facts);
    assert.deepEqual(resolveActor(who, facts), first);
    assert.deepEqual(
      resolveActor(who, known([...subagents].reverse(), [...SESSIONS].reverse())),
      first,
    );
    assert.deepEqual({ who, facts }, before);
  }
});
