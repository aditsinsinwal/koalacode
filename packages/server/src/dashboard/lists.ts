/**
 * KC-137. Pure. The pages of tasks, handoffs and activity (D-125).
 *
 * Reads: only its arguments.
 */
import {
  type AgentClient,
  type Channel,
  CLIENT_NAMES,
  type Handoff,
  type RoomEvent,
  type StatusResponse,
  TASK_STATES,
  type Task,
  type TaskState,
} from '@koalacode/core';

import { sentence } from './activity.ts';
import { type Html, html } from './html.ts';
import {
  ACTIVITY,
  actor,
  capitalized,
  HANDOFFS,
  memberPage,
  nameOf,
  navigation,
  paths,
  personIn,
  place,
  TASKS,
  time,
  type View,
} from './parts.ts';

/** One page of a list. `older` is the address of the next one, or `null` when this is the last. */
export interface Listed<T> {
  items: readonly T[];
  older: string | null;
}

/** `state` is the filter in use, or `null`. */
export function tasksPage(view: View, list: Listed<Task>, state: string | null): string {
  const address = (each: TaskState) => `${TASKS}?state=${each}`;
  const filters = [
    [TASKS, 'All'],
    ...TASK_STATES.map((each) => [address(each), stateWord(each)] as const),
  ] as const;
  const current = TASK_STATES.find((each) => each === state);
  const tasks = list.items.map((task) => taskItem(task, view.status));
  const main = html`${navigation('Tasks by state', filters, current ? address(current) : TASKS)}
${listOf('tasks', tasks, list.older)}`;
  return memberPage(TASKS, view, main);
}

export function handoffsPage(view: View, list: Listed<Handoff>): string {
  const handoffs = list.items.map((handoff) => handoffItem(handoff, view.status));
  return memberPage(HANDOFFS, view, listOf('handoffs', handoffs, list.older));
}

export function activityPage(view: View, list: Listed<RoomEvent>): string {
  const events = list.items.map(
    (event) => html`<li>
${time(event.ts)}
<p>${sentence(event, view.status)}. ${privateMark(event.channel)}</p>
</li>`,
  );
  const log = events.length === 0 ? [] : [html`<ol class="log">${events}</ol>`];
  return memberPage(ACTIVITY, view, listOf('events', log, list.older));
}

const listOf = (what: string, items: readonly Html[], older: string | null): Html =>
  html`${items.length === 0 ? html`<p>There are no ${what} to show.</p>` : items}
${older === null ? '' : html`<p><a href="${older}">Older ${what}</a></p>`}`;

function taskItem(task: Task, status: StatusResponse): Html {
  const { title, text, state, assigneeId, globs, branch } = task;
  return html`<article>
<h2>${title}</h2>
${text === '' ? '' : html`<p class="text">${text}</p>`}
<dl>
${detail('State', stateWord(state))}
${detail('Assigned to', assigneeId === null ? 'Nobody' : nameOf(assigneeId, status))}
${globs.length === 0 ? '' : detail('Paths', paths(globs))}
${branch === null ? '' : detail('Branch', place(branch))}
</dl>
</article>`;
}

function handoffItem(handoff: Handoff, status: StatusResponse): Html {
  const { createdBy, onBehalfOf, to, channel, state, branch, commit, worktree } = handoff;
  const from = actor(createdBy, personIn(onBehalfOf), status);
  return html`<article>
<h2>From ${from} to ${nameOf(to.memberId, status)} (${clientName(to.client)})</h2>
${privateMark(channel)}
<dl>
${detail('State', stateWord(state))}
${note('Done', handoff.done)}
${note('Remaining', handoff.remaining)}
${note('Open questions', handoff.openQuestions)}
${branch === null ? '' : detail('Branch', place(branch))}
${commit === null ? '' : detail('Commit', place(commit))}
${worktree === null ? '' : detail('Worktree', place(worktree))}
</dl>
</article>`;
}

const detail = (name: string, value: string | Html): Html =>
  html`<div><dt>${name}</dt><dd>${value}</dd></div>`;

/** What a member wrote, if anything. */
const note = (name: string, text: string): Html =>
  text === '' ? html`` : html`<div><dt>${name}</dt><dd class="text">${text}</dd></div>`;

const privateMark = (channel: Channel): Html =>
  channel === 'private' ? html`<strong class="mark">Private</strong>` : html``;

const stateWord = (state: string): string => capitalized(state.replace('-', ' '));

const clientName = (client: AgentClient | null): string =>
  client === null ? 'any agent' : CLIENT_NAMES[client];
