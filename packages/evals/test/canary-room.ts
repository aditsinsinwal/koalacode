/**
 * KC-251. A loopback room with one member of each role, and canaries planted where the contract says
 * only some of them may see them (docs/privacy.md, "Who can see it"; docs/api-v1.md, "Who can see what").
 *
 * Purity: I/O. A loopback room server in a temporary folder, through the server's own test helpers.
 * Reads: only what the room answers, and the room's file for the ids of events it recorded.
 *
 * Every canary is made at run time, so none is in the source. Each one says who may see it. Who may
 * see it is written out here by hand, never worked out with the filter under test.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { TestContext } from 'node:test';

import type { Id, ReportedEvent } from '@koalacode/core';

import {
  call,
  events,
  joined,
  newRoom,
  ok,
  type Person,
  type Room,
  revoke,
} from '../../server/test/http-helpers.ts';

/** The members who read, by the part they play. */
export const READERS = ['sam', 'oli', 'ana', 'ben', 'dan', 'kim'] as const;
export type Reader = (typeof READERS)[number];
export const PART: Record<Reader, string> = {
  sam: 'owner',
  oli: 'operator',
  ana: 'contributor, the author',
  ben: 'contributor, the addressee',
  dan: 'contributor, outside',
  kim: 'viewer',
};
/** Members whose access is over: `rex` is revoked, `zoe` forgotten. */
export const GONE = ['rex', 'zoe'] as const;
export type Gone = (typeof GONE)[number];

const EVERYONE: readonly Reader[] = READERS;
/** A private handoff, and the event of a private nudge: the two people, owners and operators. */
const PAIR_AND_RUNNERS: readonly Reader[] = ['ana', 'ben', 'sam', 'oli'];
/** The text of a nudge, shared or private: only its sender and the one it is for. */
const PAIR: readonly Reader[] = ['ana', 'ben'];
/** What happens in ana's private session: ana, owners and operators. */
const SESSION: readonly Reader[] = ['ana', 'sam', 'oli'];
const NOBODY: readonly Reader[] = [];

export interface Canary {
  key: string;
  value: string;
  /** Who may see it. Nobody else, anywhere. */
  who: readonly Reader[];
}

const hex = (bytes: number) => randomBytes(bytes).toString('hex');
/** Unique, and valid as a name, a path part, a branch, a worktree and a tool name. */
const mark = (tag: string) => `cnry${tag}${hex(6)}`;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const base62 = (length: number) =>
  Array.from(randomBytes(length), (byte) => ALPHABET[byte % ALPHABET.length]).join('');

/**
 * Secret-shaped text, assembled at run time like the redaction tests do, so no secret prefix is in
 * the source. Returns the text to write and the parts that may never come back.
 */
function secrets(): { text: string; plain: string[] } {
  const token = `${['k', 'c'].join('')}_${base62(43)}`;
  const word = ['pass', 'word'].join('');
  const value = hex(12);
  const user = mark('U');
  const pass = hex(10);
  const url = `https://${user}:${pass}@git.example.test/a.git`;
  return {
    text: `${token} ${word}=${value} ${url}`,
    plain: [token, token.slice(3), value, pass, `${user}:${pass}`],
  };
}

export interface Member extends Person {
  name: Reader | Gone;
  /** The session its agent reads in, of claude-code. */
  session: Id;
}

export interface Planted {
  canaries: Canary[];
  /** Ids that only some may see, to ask for as if they were known. */
  hidden: { event: Id; handoff: Id; nudge: Id };
  /** Whatever the readers must see somewhere, by key. */
  shared: string[];
}

export interface CanaryRoom {
  room: Room;
  people: Record<Reader, Member>;
  gone: Record<Gone, Member>;
  /** Plants every canary. Call it once, after anything that has to be read before. */
  plant: () => Promise<Planted>;
}

export const AGENT = (session: Id) => ({ 'Koala-Client': 'claude-code', 'Koala-Session': session });
const SESSION_BODY = {
  client: 'claude-code' as const,
  model: 'unknown',
  worktree: null,
  branch: null,
};

async function startSession(room: Room, person: Person, sessionId: Id, extra: object = {}) {
  const body = { ...SESSION_BODY, sessionId, ...extra } as const;
  ok(await call(room, 'POST /v1/sessions', { token: person.token, body }));
}

/** A room whose owner is `sam`, with one member of each role and two whose access is over. */
export async function canaryRoom(t: TestContext): Promise<CanaryRoom> {
  const room = await newRoom(t);
  const roles = { oli: 'operator', ana: 'contributor', ben: 'contributor', dan: 'contributor' };
  const people = { sam: { ...room.owner, name: 'sam', session: 's_sam' } } as Record<
    Reader,
    Member
  >;
  for (const [name, role] of Object.entries(roles)) {
    const person = await joined(room, name, role as 'operator' | 'contributor');
    people[name as Reader] = { ...person, name: name as Reader, session: `s_${name}` };
  }
  const kim = await joined(room, 'kim', 'viewer');
  people.kim = { ...kim, name: 'kim', session: 's_kim' };
  const gone = {} as Record<Gone, Member>;
  for (const name of GONE) {
    gone[name] = { ...(await joined(room, name)), name, session: `s_${name}` };
  }
  for (const each of [...Object.values(people), ...Object.values(gone)]) {
    await startSession(room, each, each.session);
  }
  return { room, people, gone, plant: () => plant(room, people, gone) };
}

async function plant(
  room: Room,
  people: Record<Reader, Member>,
  gone: Record<Gone, Member>,
): Promise<Planted> {
  const { ana, ben, sam } = people;
  const canaries: Canary[] = [];
  const add = (key: string, value: string, who: readonly Reader[]) => {
    canaries.push({ key, value, who });
    return value;
  };
  const never = (key: string, text: { text: string; plain: string[] }) => {
    text.plain.forEach((plain, index) => {
      add(`${key}.secret${index}`, plain, NOBODY);
    });
    return text.text;
  };

  // ana writes from a shared session of her own and from a private one. Her readers' session is
  // another, because a delta leaves out what the reading session did itself.
  const written = 's_anaw';
  const quiet = 's_anaq';
  await startSession(room, ana, written);
  await startSession(room, ana, quiet, {
    channel: 'private',
    worktree: add('session.worktree', mark('W'), SESSION),
    branch: add('session.branch', mark('B'), SESSION),
  });
  const as = (session: Id) => ({ token: ana.token, headers: AGENT(session) });

  // Shared items, also from the private session: every member sees them.
  const goal = `${add('goal', mark('G'), EVERYONE)} ${never('goal', secrets())}`;
  ok(await call(room, 'PUT /v1/goal', { ...as(quiet), body: { text: goal } }));
  const decision = {
    title: add('decision', mark('D'), EVERYONE),
    text: `${add('decision.text', mark('E'), EVERYONE)} ${never('decision', secrets())}`,
  };
  ok(await call(room, 'POST /v1/decisions', { ...as(quiet), body: decision }));
  const task = {
    title: add('task', mark('T'), EVERYONE),
    text: `${add('task.text', mark('F'), EVERYONE)} ${never('task', secrets())}`,
  };
  ok(await call(room, 'POST /v1/tasks', { ...as(quiet), body: task }));
  const glob = `${add('lease', mark('L'), EVERYONE)}/**`;
  ok(await call(room, 'POST /v1/leases', { ...as(quiet), body: { globs: [glob] } }));
  const to = { memberId: ben.id, client: null };
  const handoff = { to, draftedBy: 'agent', confirmedByMember: true } as const;
  ok(
    await call(room, 'POST /v1/handoffs', {
      ...as(quiet),
      body: {
        ...handoff,
        channel: 'shared',
        done: `${add('shared-handoff', mark('S'), EVERYONE)} ${never('shared-handoff', secrets())}`,
        remaining: 'Nothing.',
        openQuestions: '',
      },
    }),
  );

  // What happens in the private session itself.
  const call_ = add('session.call', `c_${mark('C')}`, SESSION);
  const tool = add('session.tool', mark('X'), SESSION);
  const path = `src/${add('session.path', mark('P'), SESSION)}.ts`;
  const reported: ReportedEvent[] = [
    {
      clientEventId: 'ce_tool',
      kind: 'tool.completed',
      data: {
        callId: call_,
        toolName: tool,
        paths: [path],
        durationMs: 5,
        offline: false,
        occurredAt: room.clock.now.toISOString(),
      },
      subagentId: null,
      correlationId: 'unknown',
      causationId: null,
      model: 'unknown',
    } as unknown as ReportedEvent,
    {
      clientEventId: 'ce_prompt',
      kind: 'prompt.submitted',
      data: { promptHash: `hmac-sha256:${hex(32)}`, characters: 40 },
      subagentId: null,
      correlationId: 'unknown',
      causationId: null,
      model: 'unknown',
    } as ReportedEvent,
  ];
  const { recorded } = ok(
    await call(room, 'POST /v1/events', { ...as(quiet), body: { events: reported } }),
  );
  recorded.forEach(({ eventId }, index) => {
    add(`session.event${index}`, eventId, SESSION);
  });

  // A private handoff and two nudges, from ana's shared session.
  const secret = await call(room, 'POST /v1/handoffs', {
    ...as(written),
    body: {
      ...handoff,
      channel: 'private',
      done: add('handoff.done', mark('H'), PAIR_AND_RUNNERS),
      remaining: `${add('handoff.remaining', mark('R'), PAIR_AND_RUNNERS)} ${never('handoff', secrets())}`,
      openQuestions: add('handoff.questions', mark('Q'), PAIR_AND_RUNNERS),
      branch: add('handoff.branch', mark('N'), PAIR_AND_RUNNERS),
      worktree: add('handoff.worktree', mark('K'), PAIR_AND_RUNNERS),
      commit: add('handoff.commit', hex(20), PAIR_AND_RUNNERS),
    },
  });
  const handoffId = add('handoff.id', ok(secret).id, PAIR_AND_RUNNERS);
  const note = (channel: 'private' | 'shared', tag: string) =>
    call(room, 'POST /v1/nudges', {
      ...as(written),
      body: {
        toMemberId: ben.id,
        channel,
        text: `${add(`${channel}-nudge.text`, mark(tag), PAIR)} ${never(`${channel}-nudge`, secrets())}`,
      },
    });
  const nudgeId = add('private-nudge.id', ok(await note('private', 'M')).id, PAIR_AND_RUNNERS);
  add('shared-nudge.id', ok(await note('shared', 'O')).id, EVERYONE);

  // The events of the private handoff and nudge, found in the file and not through a filter.
  for (const event of events(room)) {
    const data = event.data as { handoffId?: Id; nudgeId?: Id };
    if (data.handoffId === handoffId || data.nudgeId === nudgeId) {
      add(`${event.kind}.event`, event.event_id, PAIR_AND_RUNNERS);
    }
  }
  const sessionEvents = canaries.filter(({ key }) => key.startsWith('session.event'));
  const hiddenEvent = sessionEvents[0]?.value ?? assert.fail('no event of the private session');

  // No member's token ever comes back.
  for (const each of [...Object.values(people), ...Object.values(gone)]) {
    add(`token.${each.name}`, each.token, NOBODY);
  }
  // rex was a member until now, and zoe is forgotten. The forget endpoint is not built (KC-121),
  // so zoe is forgotten in the file, as the server's own tests do.
  ok(await revoke(room, gone.rex.id, sam.token));
  room.store().write((tx) => {
    const member = tx.member(gone.zoe.id) ?? assert.fail('zoe');
    tx.saveMember({ ...member, state: 'forgotten' });
  });

  const shared = canaries.filter(({ who }) => who.length === EVERYONE.length).map(({ key }) => key);
  return { canaries, hidden: { event: hiddenEvent, handoff: handoffId, nudge: nudgeId }, shared };
}

// Probing.

/** What one reader saw on one surface, by the path that showed it. */
export class Probe {
  readonly canaries: Canary[];
  /** `surface reader` to the keys of the canaries seen there. */
  readonly seen = new Map<string, Set<string>>();
  /** Every path that was read, as `surface path reader`. */
  readonly paths: string[] = [];

  constructor(canaries: Canary[]) {
    assert.ok(canaries.length > 30, 'canaries planted');
    this.canaries = canaries;
  }

  /** Fails if `text` holds a canary that `reader` must not see, and notes the ones it may. */
  read(surface: string, reader: Reader | Gone, path: string, text: string): void {
    this.paths.push(`${surface} ${path} ${reader}`);
    const key = `${surface} ${reader}`;
    const seen = this.seen.get(key) ?? new Set<string>();
    this.seen.set(key, seen);
    for (const canary of this.canaries) {
      if (!text.includes(canary.value)) continue;
      const allowed = (canary.who as readonly string[]).includes(reader);
      assert.ok(
        allowed,
        `${surface} ${path} shows ${canary.key} to ${reader} (${PART[reader as Reader] ?? 'gone'})`,
      );
      seen.add(canary.key);
    }
  }

  /**
   * Each of these canaries reached every reader who may see it, on this surface. Without this, a
   * probe that saw nothing would pass.
   */

  sees(surface: string, keys: readonly string[], readers: readonly Reader[] = READERS): void {
    for (const reader of readers) {
      const seen = this.seen.get(`${surface} ${reader}`) ?? new Set<string>();
      for (const key of keys) {
        const canary = this.canaries.find((each) => each.key === key) ?? assert.fail(key);
        if (!canary.who.includes(reader)) continue;
        assert.ok(seen.has(key), `${surface}: ${reader} (${PART[reader]}) never saw ${key}`);
      }
    }
  }

  /** The keys of canaries that `who` describes. */
  keys(filter: (canary: Canary) => boolean): string[] {
    return this.canaries.filter(filter).map(({ key }) => key);
  }
}
