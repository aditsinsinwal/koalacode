/** KC-137. The sentences of the dashboard's activity: one for every kind of event (D-125, 7 and 8). */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CLIENT_NAMES,
  type EventData,
  type EventKind,
  type Id,
  type Principal,
  type RoomEvent,
} from '@koalacode/core';

import { ACTIVITY, items, page, signedIn, wordsOf } from './dashboard-helpers.ts';
import { forgotten, hash, moveTo, newTeam, type Team } from './decide-helpers.ts';
import { at, type NewEvent } from './helpers.ts';
import { events } from './http-helpers.ts';

type Data<K extends EventKind> = (ids: { ana: Id; ben: Id; zoe: Id }) => EventData[K];

const lease = { leaseId: 'l_known', globs: ['src/lease/**'], fence: 7, expiresAt: at(7200) };
const outcome = {
  ...{ callId: 'call_1', toolName: 'Edit', paths: ['src/tool.ts'], durationMs: 35 },
  ...{ offline: false, occurredAt: at(0) },
};
const call = {
  ...{ callId: 'call_1', callHash: hash('a'), toolName: 'Edit', action: 'write' as const },
  ...{ paths: ['src/tool.ts'], outsideRepo: false, destructive: null, leaseIds: [] },
  approvalId: null,
} as const;
const session = { sessionId: 's_ana' };
const subagent = { ...session, subagentId: 'a_1' };
const approvalId = 'p_1';
const decided = { approvalId, soleHumanSelfApproval: false };

/**
 * One example of every kind, and what its sentence says, whatever the words around it. Kinds about the
 * same thing have the same data, so only their words can tell them apart.
 */
const KINDS: { [K in EventKind]: [data: Data<K>, ...says: RegExp[]] } = {
  'room.created': [() => ({ roomId: 'r_1' }), /room/i, /creat|made|set up|start/i],
  'settings.changed': [() => ({ changed: ['failMode'] }), /setting/i, /chang|updat/i],
  'member.invited': [({ ben }) => ({ memberId: ben, role: 'viewer' }), /\bben\b/, /invit/i],
  'member.joined': [({ ana }) => ({ memberId: ana, role: 'contributor' }), /join/i],
  'member.changed': [
    ({ ben }) => ({ memberId: ben, changed: ['name'] }),
    /\bben\b/,
    /chang|updat/i,
  ],
  'member.role-changed': [
    ({ ben }) => ({ memberId: ben, from: 'contributor', to: 'operator', approvalId: null }),
    ...[/\bben\b/, /role/i, /operator/i],
  ],
  'member.revoked': [
    ({ ben }) => ({ memberId: ben, tokensRevoked: 2 }),
    ...[/\bben\b/, /revok|access|sign/i],
  ],
  'member.forgotten': [
    ({ zoe }) => ({ memberId: zoe, itemsDeleted: 3 }),
    ...[/a member who is not active/, /forg[eo]t|delet|remov|eras/i],
  ],
  'session.started': [
    () => ({ ...session, client: 'codex', resumed: false }),
    ...[/session/i, /start|open|beg[au]n/i],
  ],
  'session.ended': [() => session, /session/i, /end|clos|finish|stop/i],
  'subagent.started': [
    () => ({ ...subagent, parentSubagentId: null }),
    ...[/sub-?agent/i, /start|open|beg[au]n/i],
  ],
  'subagent.ended': [() => subagent, /sub-?agent/i, /end|clos|finish|stop/i],
  'prompt.submitted': [() => ({ promptHash: hash('b'), characters: 12 }), /prompt/i],
  'turn.ended': [() => ({}), /turn|answer|repl|finish|done/i],
  'tool.decided': [
    () => ({ ...call, decision: 'allow', code: null }),
    /Edit|src\/tool\.ts/,
    /allow|may/i,
  ],
  'tool.completed': [() => outcome, /Edit|src\/tool\.ts/],
  'tool.failed': [() => outcome, /Edit|src\/tool\.ts/, /fail|did not|error/i],
  'lease.granted': [() => lease, /src\/lease/],
  'lease.renewed': [() => lease, /src\/lease/, /renew|exten|longer|kept|keep/i],
  'lease.released': [() => lease, /src\/lease/, /releas|gave|free|let go/i],
  'lease.pending': [({ ben }) => ({ ...lease, reservedFor: ben }), /src\/lease/, /\bben\b/],
  'lease.taken-over': [
    ({ ben }) => ({ ...lease, from: `human:${ben}` }),
    ...[/src\/lease/, /t(?:ook|aken|ake)/i],
  ],
  'lease.expired': [() => lease, /src\/lease/, /expir|ran out|end|time/i],
  'lease.broken': [() => ({ ...lease, approvalId }), /src\/lease/, /br[eo]+ak|broken?|took|taken/i],
  'approval.requested': [
    () => ({
      approvalId,
      subject: { actionClass: 'protected-path', paths: ['.github/ci.yml'] },
      expiresAt: at(7200),
    }),
    ...[/approv/i, /ask|request/i],
  ],
  'approval.decided': [() => ({ ...decided, state: 'approved' }), /approv/i],
  'approval.expired': [() => ({ approvalId }), /approv/i, /expir|ran out|end|time/i],
  'approval.used': [() => ({ approvalId }), /approv/i, /us(?:ed|ing)/i],
  'goal.set': [() => ({ characters: 12 }), /goal/i],
  'decision.recorded': [() => ({ decisionId: 'd_1', supersedes: null }), /decision/i],
  'task.created': [() => ({ taskId: 't_1', assigneeId: null }), /task/i, /creat|add|new|made/i],
  'task.changed': [
    () => ({ taskId: 't_1', changed: ['title'], assigneeId: null }),
    ...[/task/i, /chang|updat|edit/i],
  ],
  'handoff.posted': [
    ({ ben }) => ({ handoffId: 'h_1', toMemberId: ben, toClient: null, leaseIds: [] }),
    ...[/hand/i, /\bben\b/],
  ],
  'handoff.accepted': [
    () => ({ handoffId: 'h_1', leaseIds: [] }),
    ...[/hand/i, /accept|t(?:ook|aken)/i],
  ],
  'nudge.sent': [({ ben }) => ({ nudgeId: 'n_1', toMemberId: ben }), /nudge/i, /\bben\b/],
  'nudge.read': [() => ({ nudgeId: 'n_1' }), /nudge/i, /read/i],
  'retention.pruned': [
    () => ({ checkpointId: 'k_1', eventsDeleted: 4, itemsDeleted: 5 }),
    ...[/delet|prun|remov/i],
  ],
};
const NAMES = Object.keys(KINDS) as EventKind[];

const AGENT = 'agent:codex:s_ana';
/** Who does this kind of thing: a person alone, the server, or else an agent. */
function doerOf(kind: EventKind, ana: Id): Principal {
  if (/^(?:room|settings|member)\.|^approval\.decided|^lease\.broken/.test(kind)) {
    return `human:${ana}`;
  }
  return /\.expired$|^retention/.test(kind) ? 'system' : AGENT;
}

type Added = Partial<Pick<RoomEvent, 'actor_id' | 'on_behalf_of' | 'channel'>> & {
  kind: EventKind;
  data: object;
};
/** Adds an event for ana, a minute after the one before it. */
function add(room: Team, { kind, data, ...over }: Added): void {
  const { length } = events(room);
  moveTo(room, 60 * length);
  room.store().write((tx) => {
    tx.append({
      ...{ event_id: `e_${kind.replace('.', '_')}_${length}` },
      ...{ actor_id: doerOf(kind, room.ana.id), on_behalf_of: `human:${room.ana.id}` },
      ...{ causation_id: null, correlation_id: 'unknown', client: 'codex', model: 'unknown' },
      ...{ channel: 'shared', ...over, kind, data },
    } as unknown as NewEvent);
  });
}

/** The newest sentences as the owner sees them, oldest first, without the time: only the words count. */
async function sentences(room: Team, count: number): Promise<string[]> {
  const shown = items(await page(await signedIn(room, room.owner), ACTIVITY));
  assert.ok(shown.length >= count, `${shown.length} events`);
  return shown
    .slice(0, count)
    .map((item) => wordsOf(item, 'time'))
    .reverse();
}

test('every kind of event has a sentence of its own, with who did it', async (t) => {
  const room = await newTeam(t);
  const { ana, ben } = room;
  const zoe = await forgotten(room);
  const ids = { ana: ana.id, ben: ben.id, zoe: zoe.id };
  for (const kind of NAMES) add(room, { kind, data: KINDS[kind][0](ids) });
  const shown = await sentences(room, NAMES.length);
  for (const [index, kind] of NAMES.entries()) {
    const sentence = shown[index] ?? '';
    const [, ...says] = KINDS[kind];
    for (const each of [/\bana\b/, ...says]) assert.match(sentence, each, kind);
    const isAgent = doerOf(kind, ana.id) === AGENT;
    if (isAgent) assert.ok(sentence.includes(CLIENT_NAMES.codex), `${kind}: ${sentence}`);
    assert.doesNotMatch(sentence, /undefined|\bnull\b|\[object|NaN|l_known|hmac/, kind);
    for (const id of Object.values(ids)) assert.ok(!sentence.includes(id), `${kind}: ${sentence}`);
    for (const name of NAMES) assert.ok(!sentence.includes(name), `${kind}: ${sentence}`);
  }
  assert.equal(new Set(shown).size, NAMES.length, shown.sort().join('\n'));
});

test('a sentence says how a decision ended', async (t) => {
  const room = await newTeam(t);
  for (const state of ['approved', 'denied']) {
    add(room, { kind: 'approval.decided', data: { ...decided, state } });
  }
  add(room, { kind: 'tool.decided', data: { ...call, decision: 'allow', code: null } });
  add(room, { kind: 'tool.decided', data: { ...call, decision: 'deny', code: 'leaseRequired' } });
  const [approved = '', denied = '', allow = '', deny = ''] = await sentences(room, 4);
  const no = /den[iy]|refus|reject|block|stop|not allow/i;
  for (const each of [approved, allow]) assert.doesNotMatch(each, no);
  for (const each of [denied, deny]) assert.match(each, no);
  assert.doesNotMatch(deny, /leaseRequired/, 'no raw code');
});

test('a sentence names the person, their agent when one acted, and says when it is private', async (t) => {
  const room = await newTeam(t);
  const { ana, kim } = room;
  const zoe = await forgotten(room);
  const of = (id: Id) => ({ on_behalf_of: `human:${id}` }) as const;
  const cases: [Omit<Added, 'kind' | 'data'>, RegExp, RegExp | null][] = [
    [{ actor_id: `human:${kim.id}`, ...of(kim.id) }, /\bkim\b/, null],
    [{ actor_id: AGENT }, /\bana\b/, /\bCodex\b/],
    [{ actor_id: 'subagent:codex:a_1' }, /\bana\b/, /\bCodex\b/],
    [{ actor_id: 'agent:claude-code:s_x', ...of(ana.id) }, /\bana\b/, /\bClaude Code\b/],
    [{ actor_id: `human:${zoe.id}`, ...of(zoe.id) }, /a member who is not active/i, null],
    [{ actor_id: AGENT, channel: 'private' }, /\bana\b/, /\bCodex\b/],
  ];
  for (const [over] of cases) add(room, { kind: 'goal.set', data: { characters: 5 }, ...over });
  const shown = await sentences(room, cases.length);
  for (const [index, [over, person, agent]] of cases.entries()) {
    const sentence = shown[index] ?? '';
    assert.match(sentence, person);
    assert.match(sentence, agent ?? /^(?!.*(?:Codex|Claude Code))/);
    assert.equal(/\bprivate\b/i.test(sentence), over.channel === 'private', sentence);
  }
});
