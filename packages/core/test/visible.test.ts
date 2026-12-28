import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as core from '../src/index.ts';
import {
  CHANNELS,
  type Channel,
  type Envelope,
  type EventData,
  type EventKind,
  type Handoff,
  type HumanPrincipal,
  type LeaseEventData,
  type Nudge,
  type Principal,
  ROLES,
  type Role,
  type RoomEvent,
  type ToolOutcome,
} from '../src/index.ts';
import {
  canNameCause,
  canSeeEvent,
  canSeeHandoff,
  canSeeNudge,
  isOpenKind,
  type Viewer,
} from '../src/visible.ts';

const AT = '2027-03-04T13:00:00.000Z';
const HASH = `hmac-sha256:${'0'.repeat(64)}`;

/** `other` is named in every field that must not grant sight, so the tables test those too. */
const MEMBERS = { author: 'm_author', addressee: 'm_addressee', other: 'm_other' } as const;
type Relation = keyof typeof MEMBERS;
const RELATIONS = Object.keys(MEMBERS) as Relation[];

/** Who can see a private item, besides owners and operators. */
type Audience = 'everyone' | 'author' | 'author-and-addressee';

/** A new event kind fails the type check until someone decides who may see it. */
const AUDIENCE: Record<EventKind, Audience> = {
  'room.created': 'author',
  'settings.changed': 'author',
  'member.invited': 'author',
  'member.joined': 'author',
  'member.changed': 'author',
  'member.role-changed': 'author',
  'member.revoked': 'author',
  'member.forgotten': 'author',
  'session.started': 'author',
  'session.ended': 'author',
  'subagent.started': 'author',
  'subagent.ended': 'author',
  'prompt.submitted': 'author',
  'turn.ended': 'author',
  'tool.decided': 'author',
  'tool.completed': 'author',
  'tool.failed': 'author',
  'lease.granted': 'everyone',
  'lease.renewed': 'everyone',
  'lease.released': 'everyone',
  'lease.pending': 'everyone',
  'lease.taken-over': 'everyone',
  'lease.expired': 'everyone',
  'lease.broken': 'everyone',
  'approval.requested': 'everyone',
  'approval.decided': 'everyone',
  'approval.expired': 'everyone',
  'approval.used': 'everyone',
  'goal.set': 'author',
  'decision.recorded': 'author',
  'task.created': 'author',
  'task.changed': 'author',
  'handoff.posted': 'author-and-addressee',
  'handoff.accepted': 'author',
  'nudge.sent': 'author-and-addressee',
  'nudge.read': 'author',
  'retention.pruned': 'author',
};
const KINDS = Object.keys(AUDIENCE) as EventKind[];

const row = (author: boolean, addressee: boolean, other: boolean): Record<Relation, boolean> => ({
  author,
  addressee,
  other,
});

/** The answers for a private item, written out so that the tests hold no copy of the rule. */
const PRIVATE: Record<Audience, Record<Role, Record<Relation, boolean>>> = {
  everyone: {
    owner: row(true, true, true),
    operator: row(true, true, true),
    contributor: row(true, true, true),
    viewer: row(true, true, true),
  },
  author: {
    owner: row(true, true, true),
    operator: row(true, true, true),
    contributor: row(true, false, false),
    viewer: row(true, false, false),
  },
  'author-and-addressee': {
    owner: row(true, true, true),
    operator: row(true, true, true),
    contributor: row(true, true, false),
    viewer: row(true, true, false),
  },
};

const lease: LeaseEventData = { leaseId: 'l_1', globs: ['src/**'], fence: 1, expiresAt: AT };
const outcome: ToolOutcome = {
  callId: 'c_1',
  toolName: 'Edit',
  paths: ['src/a.ts'],
  durationMs: 5,
  offline: false,
  occurredAt: AT,
};

const DATA: EventData = {
  'room.created': { roomId: 'r_1' },
  'settings.changed': { changed: ['failMode'] },
  'member.invited': { memberId: MEMBERS.other, role: 'viewer' },
  'member.joined': { memberId: MEMBERS.other, role: 'viewer' },
  'member.changed': { memberId: MEMBERS.other, changed: ['name'] },
  'member.role-changed': {
    memberId: MEMBERS.other,
    from: 'viewer',
    to: 'contributor',
    approvalId: null,
  },
  'member.revoked': { memberId: MEMBERS.other, tokensRevoked: 1 },
  'member.forgotten': { memberId: MEMBERS.other, itemsDeleted: 1 },
  'session.started': { sessionId: 's_1', client: 'codex', resumed: false },
  'session.ended': { sessionId: 's_1' },
  'subagent.started': { sessionId: 's_1', subagentId: 'sub_1', parentSubagentId: null },
  'subagent.ended': { sessionId: 's_1', subagentId: 'sub_1' },
  'prompt.submitted': { promptHash: HASH, characters: 12 },
  'turn.ended': {},
  'tool.decided': {
    callId: 'c_1',
    callHash: HASH,
    toolName: 'Edit',
    action: 'write',
    paths: ['src/a.ts'],
    outsideRepo: false,
    destructive: null,
    decision: 'allow',
    code: null,
    leaseIds: ['l_1'],
    approvalId: null,
  },
  'tool.completed': outcome,
  'tool.failed': outcome,
  'lease.granted': lease,
  'lease.renewed': lease,
  'lease.released': lease,
  'lease.pending': { ...lease, reservedFor: MEMBERS.other },
  'lease.taken-over': { ...lease, from: `human:${MEMBERS.other}` },
  'lease.expired': lease,
  'lease.broken': { ...lease, approvalId: null },
  'approval.requested': {
    approvalId: 'a_1',
    subject: { actionClass: 'protected-path', paths: ['.github/ci.yml'] },
    expiresAt: AT,
  },
  'approval.decided': { approvalId: 'a_1', state: 'approved', soleHumanSelfApproval: false },
  'approval.expired': { approvalId: 'a_1' },
  'approval.used': { approvalId: 'a_1' },
  'goal.set': { characters: 12 },
  'decision.recorded': { decisionId: 'd_1', supersedes: null },
  'task.created': { taskId: 't_1', assigneeId: MEMBERS.other },
  'task.changed': { taskId: 't_1', changed: ['assigneeId'], assigneeId: MEMBERS.other },
  'handoff.posted': {
    handoffId: 'h_1',
    toMemberId: MEMBERS.addressee,
    toClient: null,
    leaseIds: ['l_1'],
  },
  'handoff.accepted': { handoffId: 'h_1', leaseIds: ['l_1'] },
  'nudge.sent': { nudgeId: 'n_1', toMemberId: MEMBERS.addressee },
  'nudge.read': { nudgeId: 'n_1' },
  'retention.pruned': { checkpointId: 'k_1', eventsDeleted: 1, itemsDeleted: 0 },
};

const envelope: Envelope = {
  event_id: 'e_2',
  actor_id: 'agent:claude-code:s_1',
  on_behalf_of: `human:${MEMBERS.author}`,
  causation_id: 'e_1',
  correlation_id: 'p_1',
  client: 'claude-code',
  model: 'unknown',
  channel: 'private',
  ts: AT,
  prev_hash: '1'.repeat(64),
  hash: '2'.repeat(64),
};

const event = <K extends EventKind>(
  kind: K,
  changes: Partial<Envelope> = {},
  data: EventData[K] = DATA[kind],
): RoomEvent => ({ ...envelope, ...changes, kind, data }) as RoomEvent;

const handoff = (changes: Partial<Handoff> = {}): Handoff => ({
  id: 'h_1',
  to: { memberId: MEMBERS.addressee, client: null },
  channel: 'private',
  state: 'open',
  draftedBy: 'agent',
  done: 'Added the parser.',
  remaining: 'Wire it up.',
  openQuestions: '',
  taskId: 't_1',
  branch: 'parser',
  commit: null,
  worktree: null,
  leaseIds: ['l_1'],
  acceptedAt: null,
  createdBy: 'agent:claude-code:s_1',
  onBehalfOf: `human:${MEMBERS.author}`,
  createdAt: AT,
  ...changes,
});

const nudge = (changes: Partial<Nudge> = {}): Nudge => ({
  id: 'n_1',
  toMemberId: MEMBERS.addressee,
  channel: 'private',
  text: 'Can you look at the parser?',
  readAt: null,
  createdBy: 'agent:claude-code:s_1',
  onBehalfOf: `human:${MEMBERS.author}`,
  createdAt: AT,
  ...changes,
});

const viewer = (memberId: string, role: Role = 'contributor'): Viewer => ({ memberId, role });

/** Checks one item against every role and relation. */
const checkTable = (
  label: string,
  channel: Channel,
  audience: Audience,
  canSee: (viewer: Viewer) => boolean,
): void => {
  for (const role of ROLES) {
    for (const relation of RELATIONS) {
      const expected = channel === 'shared' ? true : PRIVATE[audience][role][relation];
      const actual = canSee(viewer(MEMBERS[relation], role));
      assert.equal(actual, expected, `${label}, ${channel}, ${role}, ${relation}`);
    }
  }
};

test('index.ts exports the functions', () => {
  assert.equal(core.canNameCause, canNameCause);
  assert.equal(core.isOpenKind, isOpenKind);
  assert.equal(core.canSeeEvent, canSeeEvent);
  assert.equal(core.canSeeHandoff, canSeeHandoff);
  assert.equal(core.canSeeNudge, canSeeNudge);
});

test('every event kind, channel, role and relation gives the stated answer', () => {
  for (const kind of KINDS) {
    for (const channel of CHANNELS) {
      const item = event(kind, { channel });
      checkTable(kind, channel, AUDIENCE[kind], (reader) => canSeeEvent(item, reader));
    }
  }
});

test('a private event of an unknown kind is hidden, even when it is named like an open one', () => {
  const kinds = [
    'lease.secret',
    'approval.note',
    'lease.',
    'approval.',
    'lease',
    'approval',
    'lease.granted.note',
    'Lease.granted',
    '__proto__',
    'constructor',
    'toString',
  ];
  for (const kind of kinds) {
    const item = { ...event('goal.set'), kind } as unknown as RoomEvent;
    checkTable(kind, 'private', 'author', (reader) => canSeeEvent(item, reader));
  }
});

test('the open kinds are those that everyone sees from a private channel', () => {
  for (const kind of KINDS) {
    const item = event(kind, { channel: 'private' });
    assert.equal(isOpenKind(kind), canSeeEvent(item, viewer(MEMBERS.other)), kind);
  }
  for (const kind of ['constructor', '__proto__', 'lease.secret']) {
    assert.equal(isOpenKind(kind as EventKind), false, kind);
  }
});

test('nobody who sees an event is told of a cause that they can not see', () => {
  const readers = ROLES.flatMap((role) =>
    [...Object.values(MEMBERS), 'm_cause'].map((id) => viewer(id, role)),
  );
  const named = { open: 0, hidden: 0 };
  for (const [kind, causeKind] of KINDS.flatMap((a) => KINDS.map((b) => [a, b] as const))) {
    for (const [channel, causeChannel] of CHANNELS.flatMap((a) =>
      CHANNELS.map((b) => [a, b] as const),
    )) {
      const item = event(kind, { channel });
      for (const author of [MEMBERS.author, 'm_cause']) {
        const cause = event(causeKind, { channel: causeChannel, on_behalf_of: `human:${author}` });
        // The server asks only about a cause that the author of the event can see.
        if (!canSeeEvent(cause, viewer(MEMBERS.author))) continue;
        const told = canNameCause(item, cause);
        const why = [kind, channel, causeKind, causeChannel, author].join(' ');
        if (told) {
          for (const reader of readers.filter((each) => canSeeEvent(item, each))) {
            assert.ok(canSeeEvent(cause, reader), `${why} ${reader.memberId} ${reader.role}`);
          }
        }
        const isOpen = canSeeEvent(cause, viewer(MEMBERS.other));
        if (isOpen) assert.ok(told, why);
        if (told) named[isOpen ? 'open' : 'hidden'] += 1;
      }
    }
  }
  assert.ok(named.open > 0 && named.hidden > 0);
});

test('handoffs give the stated answer for every channel, role and relation', () => {
  for (const channel of CHANNELS) {
    const item = handoff({ channel });
    checkTable('handoff', channel, 'author-and-addressee', (reader) => canSeeHandoff(item, reader));
  }
});

test('nudges give the stated answer for every channel, role and relation', () => {
  for (const channel of CHANNELS) {
    const item = nudge({ channel });
    checkTable('nudge', channel, 'author-and-addressee', (reader) => canSeeNudge(item, reader));
  }
});

test('no other field of an event grants sight of it', () => {
  const me = 'm_named';
  const outcomeOfMine = { ...outcome, callId: me };
  const cases: [string, RoomEvent][] = [
    ['actor_id, a person', event('goal.set', { actor_id: `human:${me}` })],
    ['actor_id, a session', event('goal.set', { actor_id: `agent:codex:${me}` })],
    ['actor_id, a sub-agent', event('goal.set', { actor_id: `subagent:codex:${me}` })],
    ['event_id', event('goal.set', { event_id: me })],
    ['causation_id', event('goal.set', { causation_id: me })],
    ['correlation_id', event('goal.set', { correlation_id: me })],
    ['memberId, invited', event('member.invited', {}, { memberId: me, role: 'viewer' })],
    ['memberId, joined', event('member.joined', {}, { memberId: me, role: 'viewer' })],
    ['memberId, changed', event('member.changed', {}, { memberId: me, changed: ['caps'] })],
    [
      'memberId, role changed',
      event(
        'member.role-changed',
        {},
        { memberId: me, from: 'viewer', to: 'operator', approvalId: null },
      ),
    ],
    ['memberId, revoked', event('member.revoked', {}, { memberId: me, tokensRevoked: 1 })],
    ['memberId, forgotten', event('member.forgotten', {}, { memberId: me, itemsDeleted: 1 })],
    ['assigneeId, created', event('task.created', {}, { taskId: 't_1', assigneeId: me })],
    [
      'assigneeId, changed',
      event('task.changed', {}, { taskId: 't_1', changed: ['assigneeId'], assigneeId: me }),
    ],
    [
      'sessionId, started',
      event('session.started', {}, { sessionId: me, client: 'codex', resumed: true }),
    ],
    ['sessionId, ended', event('session.ended', {}, { sessionId: me })],
    [
      'subagentId and parentSubagentId',
      event('subagent.started', {}, { sessionId: 's_1', subagentId: me, parentSubagentId: me }),
    ],
    ['callId', event('tool.completed', {}, outcomeOfMine)],
    ['handoffId', event('handoff.accepted', {}, { handoffId: me, leaseIds: [me] })],
    ['nudgeId', event('nudge.read', {}, { nudgeId: me })],
    [
      'leaseIds of a handoff to someone else',
      event(
        'handoff.posted',
        {},
        { handoffId: me, toMemberId: MEMBERS.addressee, toClient: null, leaseIds: [me] },
      ),
    ],
    // These two fields do not belong to the kind, so only a cast can build the event.
    [
      'reservedFor on a kind that is not a lease',
      event('goal.set', {}, { characters: 1, reservedFor: me } as EventData['goal.set']),
    ],
    [
      'toMemberId on a kind that has no addressee',
      event('goal.set', {}, { characters: 1, toMemberId: me } as EventData['goal.set']),
    ],
  ];
  for (const [field, item] of cases) {
    for (const role of ['contributor', 'viewer'] as const) {
      assert.equal(canSeeEvent(item, viewer(me, role)), false, `${field}, ${role}`);
    }
    // The same event is still there for its member, so the case above is not hidden by accident.
    assert.equal(canSeeEvent(item, viewer(MEMBERS.author)), true, field);
  }
});

test('no other field of a handoff or nudge grants sight of it', () => {
  const me = 'm_named';
  const senders: Principal[] = [`human:${me}`, `agent:codex:${me}`, `subagent:codex:${me}`];
  for (const createdBy of senders) {
    assert.equal(canSeeHandoff(handoff({ createdBy }), viewer(me)), false, createdBy);
    assert.equal(canSeeNudge(nudge({ createdBy }), viewer(me)), false, createdBy);
  }
  assert.equal(canSeeHandoff(handoff({ id: me, taskId: me, leaseIds: [me] }), viewer(me)), false);
  assert.equal(canSeeNudge(nudge({ id: me }), viewer(me)), false);
});

test('an id has to match exactly', () => {
  const pairs: [named: string, reader: string][] = [
    ['m_1', 'm_10'],
    ['m_10', 'm_1'],
    ['m_1', 'M_1'],
    ['M_1', 'm_1'],
    ['m_1', 'xm_1'],
    ['m_1', 'm_1 '],
    ['m_1', ''],
    ['m_1', 'human:m_1'],
    ['human:m_1', 'm_1'],
  ];
  const canSee = (named: string, by: 'author' | 'addressee', reader: Viewer): boolean[] => {
    const onBehalfOf: HumanPrincipal = `human:${by === 'author' ? named : 'm_someone'}`;
    const to = by === 'addressee' ? named : 'm_someone-else';
    const posted = { handoffId: 'h_1', toMemberId: to, toClient: null, leaseIds: [] };
    return [
      canSeeEvent(event('handoff.posted', { on_behalf_of: onBehalfOf }, posted), reader),
      canSeeEvent(
        event('nudge.sent', { on_behalf_of: onBehalfOf }, { nudgeId: 'n_1', toMemberId: to }),
        reader,
      ),
      canSeeHandoff(handoff({ onBehalfOf, to: { memberId: to, client: null } }), reader),
      canSeeNudge(nudge({ onBehalfOf, toMemberId: to }), reader),
    ];
  };
  for (const by of ['author', 'addressee'] as const) {
    for (const [named, reader] of pairs) {
      const label = `${by} '${named}', reader '${reader}'`;
      assert.deepEqual(canSee(named, by, viewer(reader)), [false, false, false, false], label);
      assert.deepEqual(canSee(named, by, viewer(named)), [true, true, true, true], label);
    }
  }
});

test('an unknown role sees nothing, not even shared items or its own', () => {
  const roles = ['', 'admin', 'Owner', 'owner ', 'toString', '__proto__', undefined, null, 0];
  for (const role of roles as unknown as Role[]) {
    for (const memberId of Object.values(MEMBERS)) {
      const reader = viewer(memberId, 'viewer');
      const unknown: Viewer = { ...reader, role };
      for (const channel of CHANNELS) {
        const label = `role ${JSON.stringify(role)}, ${memberId}, ${channel}`;
        for (const kind of KINDS) {
          assert.equal(canSeeEvent(event(kind, { channel }), unknown), false, `${kind}, ${label}`);
        }
        assert.equal(canSeeHandoff(handoff({ channel }), unknown), false, label);
        assert.equal(canSeeNudge(nudge({ channel }), unknown), false, label);
      }
    }
  }
});

test('an unknown channel counts as private', () => {
  const channels = ['', 'team', 'Shared', 'shared ', undefined, null];
  for (const channel of channels as unknown as Channel[]) {
    const label = `channel ${JSON.stringify(channel)}`;
    for (const kind of KINDS) {
      const item = event(kind, { channel });
      checkTable(`${kind}, ${label}`, 'private', AUDIENCE[kind], (reader) =>
        canSeeEvent(item, reader),
      );
    }
    checkTable(`handoff, ${label}`, 'private', 'author-and-addressee', (reader) =>
      canSeeHandoff(handoff({ channel }), reader),
    );
    checkTable(`nudge, ${label}`, 'private', 'author-and-addressee', (reader) =>
      canSeeNudge(nudge({ channel }), reader),
    );
  }
});

test('what an agent, a sub-agent or the system did belongs to the person it acted for', () => {
  const actors: Principal[] = ['agent:claude-code:s_9', 'subagent:codex:sub_9', 'system'];
  for (const actor of actors) {
    const items: ((reader: Viewer) => boolean)[] = [
      (reader) => canSeeEvent(event('tool.completed', { actor_id: actor }), reader),
      (reader) => canSeeHandoff(handoff({ createdBy: actor }), reader),
      (reader) => canSeeNudge(nudge({ createdBy: actor }), reader),
    ];
    for (const canSee of items) {
      assert.equal(canSee(viewer(MEMBERS.author)), true, actor);
      for (const memberId of [MEMBERS.other, 's_9', 'sub_9', 'system', actor]) {
        assert.equal(canSee(viewer(memberId)), false, `${actor}, reader ${memberId}`);
      }
    }
  }
});

const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
};

test('the arguments are never changed', () => {
  // Writing to a frozen object throws in a module, so any change fails here.
  const letter = deepFreeze(handoff());
  const note = deepFreeze(nudge());
  for (const role of ROLES) {
    for (const memberId of Object.values(MEMBERS)) {
      const reader = deepFreeze(viewer(memberId, role));
      for (const kind of KINDS) {
        const item = deepFreeze(event(kind, {}, structuredClone(DATA[kind])));
        assert.doesNotThrow(() => canSeeEvent(item, reader), kind);
      }
      assert.doesNotThrow(() => canSeeHandoff(letter, reader));
      assert.doesNotThrow(() => canSeeNudge(note, reader));
    }
  }
});

test('canaries in private items reach only the people who may see them', () => {
  // The canaries are ids and text inside the items. An event_id would be a poor canary, because a
  // visible event may name a hidden one in causation_id (D-105).
  const forAda = { on_behalf_of: 'human:m_ada', actor_id: 'agent:codex:s_ada' } as const;
  const forBo = { on_behalf_of: 'human:m_bo', actor_id: 'human:m_bo' } as const;
  const log: RoomEvent[] = [
    event(
      'decision.recorded',
      { ...forAda, channel: 'shared' },
      { decisionId: 'canary-shared', supersedes: null },
    ),
    event('decision.recorded', forAda, { decisionId: 'canary-ada-decision', supersedes: null }),
    event('task.created', forAda, { taskId: 'canary-ada-task', assigneeId: 'm_cy' }),
    event('lease.granted', forAda, { ...lease, leaseId: 'canary-ada-lease' }),
    event('nudge.sent', forAda, { nudgeId: 'canary-ada-to-bo', toMemberId: 'm_bo' }),
    event('decision.recorded', forBo, { decisionId: 'canary-bo-decision', supersedes: null }),
    event('handoff.posted', forBo, {
      handoffId: 'canary-bo-to-ada',
      toMemberId: 'm_ada',
      toClient: null,
      leaseIds: [],
    }),
  ];
  const handoffs = [
    handoff({
      onBehalfOf: 'human:m_bo',
      to: { memberId: 'm_ada', client: null },
      done: 'canary-handoff-text',
    }),
  ];
  const nudges = [
    nudge({ onBehalfOf: 'human:m_ada', toMemberId: 'm_bo', text: 'canary-nudge-text' }),
  ];

  const canaries = [
    'canary-shared',
    'canary-ada-decision',
    'canary-ada-task',
    'canary-ada-lease',
    'canary-ada-to-bo',
    'canary-bo-decision',
    'canary-bo-to-ada',
    'canary-handoff-text',
    'canary-nudge-text',
  ];
  const ada = canaries.filter((canary) => canary !== 'canary-bo-decision');
  const bo = [
    'canary-shared',
    'canary-ada-lease',
    'canary-ada-to-bo',
    'canary-bo-decision',
    'canary-bo-to-ada',
    'canary-handoff-text',
    'canary-nudge-text',
  ];
  const unrelated = ['canary-shared', 'canary-ada-lease'];
  const readers: [Viewer, string[]][] = [
    [viewer('m_owner', 'owner'), canaries],
    [viewer('m_operator', 'operator'), canaries],
    [viewer('m_ada', 'contributor'), ada],
    [viewer('m_bo', 'viewer'), bo],
    // Cy is the assignee of Ada's private task, which grants nothing.
    [viewer('m_cy', 'contributor'), unrelated],
    [viewer('m_dee', 'viewer'), unrelated],
  ];
  for (const [reader, expected] of readers) {
    const seen = JSON.stringify({
      events: log.filter((item) => canSeeEvent(item, reader)),
      handoffs: handoffs.filter((item) => canSeeHandoff(item, reader)),
      nudges: nudges.filter((item) => canSeeNudge(item, reader)),
    });
    const found = canaries.filter((canary) => seen.includes(canary));
    assert.deepEqual(found, expected, `${reader.memberId}, ${reader.role}`);
  }
});
