/**
 * KC-106. Turns each kind of item in the brief into its text: a head and a body (D-107).
 *
 * Purity: pure.
 * Reads: only its arguments.
 *
 * Text from the input reaches the output only through `cleanText` and `cleanLine`.
 */
import type { Approval } from './approvals.ts';
import type { RoomEvent } from './events.ts';
import type { Id } from './ids.ts';
import type { Lease } from './leases.ts';
import type { Authorship, Decision, Goal, Handoff, Nudge, Task } from './memory.ts';
import type { HumanPrincipal, Principal } from './principals.ts';
import { cleanLine, cleanText } from './text.ts';

/** Every member's name by id. */
export type Names = ReadonlyMap<Id, string>;

const PATHS_LENGTH = 300;

/** Each block may have several lines. An empty block has none. */
export function itemText(head: string, ...blocks: string[]): string {
  const body = blocks.filter((block) => block !== '').flatMap((block) => block.split('\n'));
  return [`- ${head}`, ...body.map((line) => `  | ${line}`)].join('\n');
}

/** Anything in a head that is not fixed: a name, an id, a time, a state. */
export function word(text: string): string {
  return cleanLine(text, 64) || 'unknown';
}

export function goalText(goal: Goal | null, names: Names): string {
  if (goal === null) return itemText('none set');
  return itemText(byAt(goal, names), cleanText(goal.text, 2_000));
}

/** Who has a lease, or who it is kept for. */
export function leaseOwner(lease: Lease): Id | null {
  return lease.state === 'pending' ? lease.reservedFor : lease.memberId;
}

/** `ended` is the reason, for a lease that is gone. */
export function leaseText(
  lease: Lease,
  mine: boolean,
  ended: string | undefined,
  names: Names,
): string {
  const id = `lease ${word(lease.id)}`;
  const until = `until ${word(lease.expiresAt)}`;
  const pending = lease.state === 'pending';
  let head: string;
  if (ended !== undefined) head = `${id} ended (${ended})`;
  else if (mine) head = `${id} ${until}${pending ? ', waiting for you to claim it' : ''}`;
  else if (pending) head = `${id}, kept for ${nameOf(lease.reservedFor, names)} ${until}`;
  else head = `${id}, ${who(lease.memberId, lease.holder, names)} ${until}`;
  return itemText(head, pathList(lease.globs));
}

export function approvalText(approval: Approval, names: Names): string {
  const { state, subject } = approval;
  const head = `approval ${word(approval.id)}, ${word(subject.actionClass)}`;
  if (state === 'expired') return itemText(`${head}, expired`);
  if (state !== 'pending') {
    const decider = approval.decidedBy === null ? null : personId(approval.decidedBy);
    const result = state === 'denied' ? 'denied' : 'approved';
    return itemText(`${head}, ${result} by ${nameOf(decider, names)}`);
  }
  const asker = who(personId(approval.onBehalfOf), approval.requestedBy, names);
  return itemText(
    `${head}, asked by ${asker}, open until ${word(approval.expiresAt)}`,
    ...subjectBlocks(subject, names),
  );
}

function subjectBlocks(subject: Approval['subject'], names: Names): string[] {
  switch (subject.actionClass) {
    case 'destructive':
      return [
        word(subject.operation),
        subject.paths === null ? 'paths unknown' : pathList(subject.paths),
      ];
    case 'protected-path':
      return [pathList(subject.paths)];
    case 'lease-break':
      return [`lease ${word(subject.leaseId)}`];
    case 'role-change':
      return [`${nameOf(subject.memberId, names)} to ${word(subject.role)}`];
  }
}

export function nudgeText(nudge: Nudge, names: Names): string {
  return itemText(`${word(nudge.id)} ${byAt(nudge, names)}`, cleanText(nudge.text, 500));
}

export function taskText(task: Task, names: Names): string {
  const assignee = task.assigneeId === null ? 'nobody' : nameOf(task.assigneeId, names);
  return itemText(
    `${word(task.id)}, ${word(task.state)}, assigned to ${assignee}, by ${author(task, names)}, updated at ${word(task.updatedAt)}`,
    cleanLine(task.title, 120),
    cleanText(task.text, 200),
  );
}

export function handoffText(handoff: Handoff, names: Names): string {
  const { to } = handoff;
  const recipient = `${nameOf(to.memberId, names)} (${to.client === null ? 'any client' : word(to.client)})`;
  const drafted = handoff.draftedBy === 'agent' ? ', drafted by an agent' : '';
  return itemText(
    `${word(handoff.id)}, ${word(handoff.state)}, from ${author(handoff, names)} to ${recipient} at ${word(handoff.createdAt)}${drafted}`,
    labelled('done', cleanText(handoff.done, 400)),
    labelled('remaining', cleanText(handoff.remaining, 400)),
    labelled('open questions', cleanText(handoff.openQuestions, 400)),
    labelled('branch', cleanLine(handoff.branch ?? '', 255)),
    labelled('commit', cleanLine(handoff.commit ?? '', 255)),
    labelled('worktree', cleanLine(handoff.worktree ?? '', 255)),
    handoff.taskId === null ? '' : labelled('task', word(handoff.taskId)),
  );
}

/** `sayReplaced` names the decision that this one replaces, if any. */
export function decisionText(decision: Decision, names: Names, sayReplaced: boolean): string {
  const { id, supersedes } = decision;
  const replaces =
    sayReplaced && supersedes !== null && supersedes !== id
      ? `, replaces ${word(supersedes)},`
      : '';
  return itemText(
    `${word(id)}${replaces} ${byAt(decision, names)}`,
    cleanLine(decision.title, 120),
    cleanText(decision.text, 400),
  );
}

/** Counts and ids only (brief §6). Needs at least one event. */
export function activityText(events: readonly RoomEvent[]): string {
  let first = events[0];
  let last = events[0];
  for (const one of events) {
    if (first === undefined || one.ts < first.ts) first = one;
    if (last === undefined || one.ts >= last.ts) last = one;
  }
  const denied = events.filter(
    (one) => one.kind === 'tool.decided' && one.data.decision === 'deny',
  ).length;
  return itemText(
    `${events.length} ${events.length === 1 ? 'event' : 'events'} since ${word(first?.ts ?? '')}`,
    `kinds: ${counts(events.map((one) => one.kind))}`,
    `members: ${counts(events.map((one) => personId(one.on_behalf_of)))}`,
    denied === 0 ? '' : `denied tool calls: ${denied}`,
    `last event: ${word(last?.event_id ?? '')}`,
  );
}

/** How often each value occurs: the most frequent first, then by code units. */
function counts(values: readonly string[]): string {
  const found = new Map<string, number>();
  for (const value of values) found.set(value, (found.get(value) ?? 0) + 1);
  return [...found]
    .sort(([a, countA], [b, countB]) => countB - countA || (a < b ? -1 : 1))
    .map(([value, count]) => `${word(value)} ${count}`)
    .join(', ');
}

/** As many as fit on the line, and how many more there are. The first is always there. */
function pathList(paths: readonly string[]): string {
  let line = '';
  let shown = 0;
  for (const path of paths) {
    const clean = cleanLine(path, 1_024) || 'unknown';
    const longer = shown === 0 ? cleanLine(clean, PATHS_LENGTH) : `${line}, ${clean}`;
    if ([...longer].length > PATHS_LENGTH) break;
    line = longer;
    shown += 1;
  }
  return shown === paths.length ? line : `${line}, and ${paths.length - shown} more`;
}

function labelled(label: string, text: string): string {
  return text === '' ? '' : `${label}: ${text}`;
}

function byAt(item: Authorship, names: Names): string {
  return `by ${author(item, names)} at ${word(item.createdAt)}`;
}

function author(item: Authorship, names: Names): string {
  return who(personId(item.onBehalfOf), item.createdBy, names);
}

/** The person, and the client when an agent acted for them. */
function who(memberId: Id, principal: Principal, names: Names): string {
  const client = /^(?:sub)?agent:(claude-code|codex):/.exec(principal)?.[1];
  return nameOf(memberId, names) + (client === undefined ? '' : ` (${client})`);
}

function nameOf(memberId: Id | null, names: Names): string {
  return word(memberId === null ? '' : (names.get(memberId) ?? ''));
}

export function personId(person: HumanPrincipal): Id {
  return person.slice('human:'.length);
}
