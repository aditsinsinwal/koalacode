/**
 * KC-106. Renders the brief and its deltas as text for an agent's context (brief §6, D-107).
 *
 * Purity: pure.
 * Reads: only its arguments. The caller has already left out what the member can't see and what has
 * expired.
 *
 * This file chooses what to show. `render-items.ts` turns each item into clean text, and
 * `render-fit.ts` drops what is over the budget and joins the rest.
 */
import type { Approval } from './approvals.ts';
import { BRIEF_SECTIONS, type Brief, type BriefSectionId } from './brief.ts';
import type { RoomEvent } from './events.ts';
import type { Id, Timestamp } from './ids.ts';
import type { Lease } from './leases.ts';
import type { Authorship, Decision, Goal, Handoff, Nudge, Task } from './memory.ts';
import type { AgentPrincipal, HumanPrincipal } from './principals.ts';
import { dropToFit, finish, type Item, joinSections, newestFirst, tokens } from './render-fit.ts';
import {
  activityText,
  approvalText,
  decisionText,
  goalText,
  handoffText,
  itemText,
  leaseOwner,
  leaseText,
  type Names,
  nudgeText,
  personId,
  taskText,
  word,
} from './render-items.ts';
import type { MemberSummary } from './settings.ts';

export interface BriefInput {
  me: MemberSummary;
  /** Every member's name by id. A missing one shows as `unknown`. */
  names: Names;
  goal: Goal | null;
  /** Every current lease in the room. */
  leases: readonly Lease[];
  /** Those this member asked for or may decide, in any state. */
  approvals: readonly Approval[];
  /** Unread, addressed to this member. */
  nudges: readonly Nudge[];
  tasks: readonly Task[];
  handoffs: readonly Handoff[];
  decisions: readonly Decision[];
  /** Recent activity, for the digest. */
  events: readonly RoomEvent[];
  /** In tokens. */
  roomBudget: number;
  /** From the query. It can only lower the room's. */
  budget: number | null;
  /** Passed through. */
  cursor: string;
}

export interface DeltaInput extends BriefInput {
  /** As they were when they ended. */
  endedLeases: readonly Lease[];
  /** Events since the cursor that this member can see, oldest first. */
  changes: readonly RoomEvent[];
  /** Changes this principal made itself are skipped. */
  reader: HumanPrincipal | AgentPrincipal;
}

/** How many of the newest items the full brief shows. */
export const BRIEF_LAST = { handoffs: 5, decisions: 10 };

/** What to show, before it is ordered, rendered and cut to the budget. */
interface Selection {
  kind: Brief['kind'];
  /** Gives the items of a delta their age. `null` in the full brief. */
  changed: Changes | null;
  /** `undefined` leaves the section out. `null` says that none is set. */
  goal: Goal | null | undefined;
  role: boolean;
  leases: readonly Lease[];
  /** Why a lease ended, for the ones that did. */
  ended: ReadonlyMap<Id, string>;
  approvals: readonly Approval[];
  nudges: readonly Nudge[];
  tasks: readonly Task[];
  handoffs: readonly Handoff[];
  decisions: readonly Decision[];
  events: readonly RoomEvent[];
  last: { handoffs: number; decisions: number };
}

/** What others changed: by id, when it last did. */
interface Changes {
  goal: boolean;
  role: boolean;
  leases: Map<Id, Timestamp>;
  requests: Map<Id, Timestamp>;
  results: Map<Id, Timestamp>;
  tasks: Map<Id, Timestamp>;
  handoffs: Map<Id, Timestamp>;
  decisions: Map<Id, Timestamp>;
}

export function renderBrief(input: BriefInput): Brief {
  return render(input, {
    kind: 'full',
    changed: null,
    goal: input.goal,
    role: true,
    leases: input.leases,
    ended: new Map(),
    approvals: input.approvals.filter(({ state }) => state === 'pending'),
    nudges: input.nudges,
    tasks: input.tasks.filter(({ state }) => state === 'open' || state === 'in-progress'),
    handoffs: input.handoffs,
    decisions: withoutReplaced(input.decisions),
    events: input.events,
    last: BRIEF_LAST,
  });
}

export function renderDelta(input: DeltaInput): Brief {
  const changed = readChanges(input);
  const current = new Set(input.leases.map(({ id }) => id));
  const endedLeases = input.endedLeases.filter(({ id }) => !current.has(id));
  const reasons = endReasons(input.changes);
  return render(input, {
    kind: 'delta',
    changed,
    goal: changed.goal ? (input.goal ?? undefined) : undefined,
    role: changed.role,
    leases: [...input.leases, ...endedLeases].filter(({ id }) => changed.leases.has(id)),
    ended: new Map(endedLeases.map(({ id }) => [id, reasons.get(id) ?? 'moved'])),
    approvals: input.approvals.filter(({ id, state, onBehalfOf }) =>
      state === 'pending'
        ? changed.requests.has(id)
        : changed.results.has(id) && personId(onBehalfOf) === input.me.id,
    ),
    nudges: [],
    tasks: input.tasks.filter(({ id }) => changed.tasks.has(id)),
    handoffs: input.handoffs.filter(({ id }) => changed.handoffs.has(id)),
    decisions: withoutReplaced(input.decisions).filter(({ id }) => changed.decisions.has(id)),
    events: [],
    last: { handoffs: Infinity, decisions: Infinity },
  });
}

function readChanges({ changes, reader, me }: DeltaInput): Changes {
  const changed: Changes = {
    goal: false,
    role: false,
    leases: new Map(),
    requests: new Map(),
    results: new Map(),
    tasks: new Map(),
    handoffs: new Map(),
    decisions: new Map(),
  };
  for (const event of changes) {
    if (event.actor_id === reader) continue;
    switch (event.kind) {
      case 'goal.set':
        changed.goal = true;
        break;
      case 'member.role-changed':
        if (event.data.memberId === me.id) changed.role = true;
        break;
      case 'lease.granted':
      case 'lease.released':
      case 'lease.pending':
      case 'lease.taken-over':
      case 'lease.expired':
      case 'lease.broken':
        setLatest(changed.leases, event.data.leaseId, event.ts);
        break;
      case 'approval.requested':
        setLatest(changed.requests, event.data.approvalId, event.ts);
        break;
      case 'approval.decided':
      case 'approval.expired':
        setLatest(changed.results, event.data.approvalId, event.ts);
        break;
      case 'task.created':
      case 'task.changed':
        setLatest(changed.tasks, event.data.taskId, event.ts);
        break;
      case 'handoff.posted':
      case 'handoff.accepted':
        setLatest(changed.handoffs, event.data.handoffId, event.ts);
        break;
      case 'decision.recorded':
        setLatest(changed.decisions, event.data.decisionId, event.ts);
        break;
    }
  }
  return changed;
}

function setLatest(times: Map<Id, Timestamp>, id: Id, ts: Timestamp): void {
  const known = times.get(id);
  if (known === undefined || ts > known) times.set(id, ts);
}

/** By lease, from its last event, whoever caused it. */
function endReasons(changes: readonly RoomEvent[]): Map<Id, string> {
  const reasons = new Map<Id, string>();
  for (const event of changes) {
    switch (event.kind) {
      case 'lease.released':
        reasons.set(event.data.leaseId, 'released');
        break;
      case 'lease.expired':
        reasons.set(event.data.leaseId, 'expired');
        break;
      case 'lease.broken':
        reasons.set(event.data.leaseId, 'broken');
        break;
      case 'lease.granted':
      case 'lease.renewed':
      case 'lease.pending':
      case 'lease.taken-over':
        reasons.set(event.data.leaseId, 'moved');
        break;
    }
  }
  return reasons;
}

function withoutReplaced(decisions: readonly Decision[]): Decision[] {
  const replaced = new Set(
    decisions.filter((one) => one.supersedes !== one.id).map((one) => one.supersedes),
  );
  return decisions.filter(({ id }) => !replaced.has(id));
}

// From a selection to the brief

function render(input: BriefInput, show: Selection): Brief {
  const { me, names } = input;
  const { changed } = show;
  const leases = (mine: boolean): Item[] =>
    toItems(
      show.leases.filter((one) => (leaseOwner(one) === me.id) === mine),
      (one) => changed?.leases.get(one.id) ?? one.grantedAt,
      (one) => leaseText(one, mine, show.ended.get(one.id), names),
      () => mine,
    );
  const byCreation = <T extends Authorship & { id: Id }>(
    list: readonly T[],
    textOf: (one: T, names: Names) => string,
    changedAt?: ReadonlyMap<Id, Timestamp>,
  ): Item[] =>
    toItems(
      list,
      (one) => changedAt?.get(one.id) ?? one.createdAt,
      (one) => textOf(one, names),
    );
  const handoffs = newestFirst(show.handoffs, (one) => one.createdAt);
  const decisions = newestFirst(show.decisions, (one) => one.createdAt);

  const contents: Record<BriefSectionId, { title: string; items: Item[]; omitted?: number }> = {
    goal: {
      title: 'Goal:',
      items: show.goal === undefined ? [] : [fixedItem(goalText(show.goal, names))],
    },
    me: {
      title: 'You:',
      items: [
        ...(show.role ? [fixedItem(itemText(`${word(me.name)}, ${word(me.role)}`))] : []),
        ...leases(true),
        ...toItems(
          show.approvals,
          ({ id, state, requestedAt }) =>
            (state === 'pending' ? changed?.requests : changed?.results)?.get(id) ?? requestedAt,
          (one) => approvalText(one, names),
          // A result is shown only once: `room_status` lists no closed approvals.
          ({ state }) => state !== 'pending',
        ),
      ],
    },
    nudges: { title: 'Unread nudges to you:', items: byCreation(show.nudges, nudgeText) },
    'other-leases': { title: 'Leases of others:', items: leases(false) },
    'open-tasks': {
      title: show.kind === 'full' ? 'Open tasks:' : 'Tasks:',
      items: toItems(
        show.tasks,
        (one) => changed?.tasks.get(one.id) ?? one.updatedAt,
        (one) => taskText(one, names),
      ),
    },
    handoffs: {
      title: 'Handoffs:',
      items: byCreation(handoffs.slice(0, show.last.handoffs), handoffText, changed?.handoffs),
      omitted: Math.max(0, handoffs.length - show.last.handoffs),
    },
    decisions: {
      title: 'Decisions:',
      items: byCreation(
        decisions.slice(0, show.last.decisions),
        (one) => decisionText(one, names, show.kind === 'delta'),
        changed?.decisions,
      ),
      omitted: Math.max(0, decisions.length - show.last.decisions),
    },
    activity: {
      title: 'Recent activity:',
      // No age, so it is the first to go.
      items:
        show.events.length === 0
          ? []
          : [{ id: '', age: '', keep: false, text: activityText(show.events) }],
    },
  };

  const sections = BRIEF_SECTIONS.map((id) => ({ id, omitted: 0, ...contents[id] }));
  const limit = Math.min(input.roomBudget, input.budget ?? input.roomBudget);
  const shown = dropToFit(sections, limit).map(finish);
  // "none set" stands in the goal's place, but is no goal.
  const counted = shown.map((one) =>
    one.id === 'goal' && show.goal === null ? { ...one, shown: 0 } : one,
  );
  const withText = counted.filter((one) => one.text !== '');
  const text = joinSections(withText);
  return {
    kind: show.kind,
    text,
    estimatedTokens: tokens(text.length),
    sections: show.kind === 'full' ? counted : withText,
    cursor: input.cursor,
  };
}

function fixedItem(text: string): Item {
  return { id: '', age: '', keep: true, text };
}

function toItems<T extends { id: Id }>(
  list: readonly T[],
  ageOf: (one: T) => Timestamp,
  textOf: (one: T) => string,
  keep: (one: T) => boolean = () => false,
): Item[] {
  return newestFirst(list, ageOf).map((one) => ({
    id: one.id,
    age: ageOf(one),
    keep: keep(one),
    text: textOf(one),
  }));
}
