/**
 * KC-137. Pure. One sentence for each kind of event (D-125, 7).
 *
 * Reads: only its arguments.
 */
import {
  type ActionClass,
  type ApprovalSubject,
  CLIENT_NAMES,
  type ErrorCode,
  type EventData,
  type EventKind,
  type Principal,
  type RoomEvent,
  type RoomSettings,
  type StatusResponse,
  type ToolOutcome,
} from '@koalacode/core';

import { type Html, html } from './html.ts';
import { actor, nameOf, OPERATIONS, personIn, place } from './parts.ts';

/** Without its full stop. */
export function sentence(event: RoomEvent, status: StatusResponse): Html {
  const who = actor(event.actor_id, personIn(event.on_behalf_of), status);
  // The kind and the data belong together, which the types can't follow.
  const say = SENTENCES[event.kind] as (who: Html, data: object, status: StatusResponse) => Html;
  return say(who, event.data, status);
}

const SENTENCES: {
  [K in EventKind]: (who: Html, data: EventData[K], status: StatusResponse) => Html;
} = {
  'room.created': (who) => html`${who} created the room`,
  'settings.changed': (who, { changed }) =>
    html`${who} changed these settings: ${series(changed.map((name) => SETTINGS[name]))}`,

  // The API doesn't name someone who hasn't joined yet.
  'member.invited': (who, { memberId, role }, { members }) =>
    html`${who} invited ${members.find(({ id }) => id === memberId)?.name ?? 'someone'} with the role ${role}`,
  'member.joined': (who, { role }) => html`${who} joined the room with the role ${role}`,
  'member.changed': (who, { memberId, changed }, status) =>
    html`${who} changed the ${series(changed.map((name) => MEMBER_FIELDS[name]))} of ${nameOf(memberId, status)}`,
  'member.role-changed': (who, { memberId, from, to }, status) =>
    html`${who} changed the role of ${nameOf(memberId, status)} from ${from} to ${to}`,
  'member.revoked': (who, { memberId }, status) =>
    html`${who} revoked the access of ${nameOf(memberId, status)}`,
  'member.forgotten': (who, { memberId, itemsDeleted }, status) =>
    html`${who} removed ${nameOf(memberId, status)} and deleted ${count(itemsDeleted, 'item')}`,

  'session.started': (who, { resumed }) =>
    html`${who} ${resumed ? 'went on with' : 'started'} a session`,
  'session.ended': (who) => html`${who} ended a session`,
  'subagent.started': (who) => html`${who} started a sub-agent`,
  'subagent.ended': (who) => html`${who} ended a sub-agent`,

  'prompt.submitted': (who) => html`${who} got a prompt`,
  'turn.ended': (who) => html`${who} finished a turn`,

  'tool.decided': (who, { decision, toolName, paths, code }) => {
    const call = html`${toolName}${on(paths)}`;
    if (decision === 'allow') return html`${who} was allowed ${call}`;
    const reason = code === null ? undefined : REASONS[code];
    return html`${who} was denied ${call}${reason === undefined ? '' : `, because ${reason}`}`;
  },
  'tool.completed': (who, outcome) => html`${who} used ${used(outcome)}`,
  'tool.failed': (who, outcome) => html`${who} tried ${used(outcome)}, and it failed`,

  'lease.granted': (who, { globs }) => html`${who} claimed ${places(globs)}`,
  'lease.renewed': (who, { globs }) => html`${who} renewed the claim on ${places(globs)}`,
  'lease.released': (who, { globs }) => html`${who} released the claim on ${places(globs)}`,
  'lease.pending': (who, { globs, reservedFor }, status) =>
    html`${who} kept the claim on ${places(globs)} for ${nameOf(reservedFor, status)}`,
  'lease.taken-over': (who, { globs, from }, status) =>
    html`${who} took over the claim on ${places(globs)} from ${holder(from, status)}`,
  'lease.expired': (who, { globs }) => html`The claim of ${who} on ${places(globs)} has expired`,
  'lease.broken': (who, { globs }) => html`${who} took away the claim on ${places(globs)}`,

  'approval.requested': (who, { subject }, status) =>
    html`${who} asked for approval to ${request(subject, status)}`,
  'approval.decided': (who, { state, soleHumanSelfApproval }) =>
    html`${who} ${state} ${soleHumanSelfApproval ? 'their own request, as the only person in the room' : 'a request'}`,
  'approval.expired': (who) => html`The approval that ${who} asked for has expired`,
  'approval.used': (who) => html`${who} used an approval`,

  'goal.set': (who) => html`${who} set the goal`,
  'decision.recorded': (who, { supersedes }) =>
    html`${who} recorded a decision${supersedes === null ? '' : ' that replaces an earlier one'}`,
  'task.created': (who, { assigneeId }, status) =>
    html`${who} added a task${assigneeId === null ? '' : ` for ${nameOf(assigneeId, status)}`}`,
  'task.changed': (who, { changed }) =>
    html`${who} changed the ${series(changed.map((name) => TASK_FIELDS[name]))} of a task`,
  'handoff.posted': (who, { toMemberId, toClient }, status) =>
    html`${who} handed work over to ${nameOf(toMemberId, status)}${toClient === null ? '' : ` (${CLIENT_NAMES[toClient]})`}`,
  'handoff.accepted': (who) => html`${who} accepted a handoff`,
  'nudge.sent': (who, { toMemberId }, status) =>
    html`${who} sent a nudge to ${nameOf(toMemberId, status)}`,
  'nudge.read': (who) => html`${who} read a nudge`,

  'retention.pruned': (who, { eventsDeleted, itemsDeleted }) =>
    html`The server deleted ${count(eventsDeleted, 'old event')} and ${count(itemsDeleted, 'old item')}, as set by ${who}`,
};

const SETTINGS: Record<keyof RoomSettings, string> = {
  roomName: 'the name of the room',
  failMode: 'what may run without the server',
  retention: 'how long history is kept',
  protectedPaths: 'protected files',
  approvalPolicy: 'approvals',
  briefTokenBudget: 'the length of briefs',
};

const MEMBER_FIELDS: Record<EventData['member.changed']['changed'][number], string> = {
  name: 'name',
  caps: 'daily limits',
};

const TASK_FIELDS: Record<EventData['task.changed']['changed'][number], string> = {
  title: 'title',
  text: 'text',
  state: 'state',
  assigneeId: 'assignee',
  globs: 'paths',
  branch: 'branch',
};

/**
 * Why a tool call was denied. Core's messages speak to the person who made the call, and need more than the
 * code, which is all that an event has.
 */
const REASONS: Partial<Record<ErrorCode, string>> = {
  roleDenied: 'their role does not allow it',
  leaseRequired: 'they had not claimed the files',
  leaseConflict: 'the files were already claimed',
  staleFence: 'their claim was out of date',
  protectedPath: 'protected files need approval',
  approvalRequired: 'it needs approval',
  approvalPending: 'it was still waiting for approval',
  capReached: 'they had reached their daily limit',
};

const REQUESTS: {
  [C in ActionClass]: (
    subject: Extract<ApprovalSubject, { actionClass: C }>,
    status: StatusResponse,
  ) => Html;
} = {
  destructive: ({ operation, paths }) => {
    if (paths === null) return html`${OPERATIONS[operation]}, with unknown paths`;
    return html`${OPERATIONS[operation]}${paths.length === 0 ? '' : html`: ${places(paths)}`}`;
  },
  'protected-path': ({ paths }) => html`change protected files: ${places(paths)}`,
  'lease-break': () => html`take away a claim`,
  'role-change': ({ memberId, role }, status) =>
    html`change the role of ${nameOf(memberId, status)} to ${role}`,
};

function request(subject: ApprovalSubject, status: StatusResponse): Html {
  // The key and the subject belong together, which the types can't follow.
  const show = REQUESTS[subject.actionClass] as (subject: object, status: StatusResponse) => Html;
  return show(subject, status);
}

/** The event doesn't say whose session it was. */
function holder(from: Principal, status: StatusResponse): string {
  const [, client] = /^(?:sub)?agent:(claude-code|codex):/.exec(from) ?? [];
  if (client === undefined) return nameOf(from.slice('human:'.length), status);
  return `a session of ${CLIENT_NAMES[client as keyof typeof CLIENT_NAMES]}`;
}

const used = ({ toolName, paths, offline }: ToolOutcome): Html =>
  html`${toolName}${on(paths)}${offline ? ' while the room was out of reach' : ''}`;

/** Nothing when a call has no paths, or when they are unknown. */
const on = (paths: readonly string[] | null): Html =>
  paths === null || paths.length === 0 ? html`` : html` on ${places(paths)}`;

const MOST_PLACES = 3;

function places(items: readonly string[]): Html {
  const more = items.length - MOST_PLACES;
  return series([...items.slice(0, MOST_PLACES).map(place), ...(more > 0 ? [`${more} more`] : [])]);
}

/** Such as "a, b and c". */
const series = (items: readonly (string | Html)[]): Html =>
  html`${items.map((item, index) => {
    if (index === 0) return html`${item}`;
    return html`${index === items.length - 1 ? ' and ' : ', '}${item}`;
  })}`;

const count = (number: number, what: string): string =>
  `${number} ${what}${number === 1 ? '' : 's'}`;
