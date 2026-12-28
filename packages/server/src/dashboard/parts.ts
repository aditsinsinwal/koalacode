/**
 * KC-130. KC-137. KC-139. Pure. What the dashboard's pages are made of: their addresses, the frame around each, and the
 * parts that they share (D-124, 11).
 *
 * Reads: only its arguments.
 */
import {
  type AgentClient,
  CLIENT_NAMES,
  type DestructiveOperation,
  type HumanPrincipal,
  type Id,
  type Principal,
  type StatusResponse,
  type Timestamp,
} from '@koalacode/core';

import { type Html, html, visible } from './html.ts';

export const HOME = '/dashboard';
export const SIGN_IN = '/dashboard/sign-in';
export const SIGN_OUT = '/dashboard/sign-out';
export const APPROVALS = '/dashboard/approvals';
export const TASKS = '/dashboard/tasks';
export const HANDOFFS = '/dashboard/handoffs';
export const ACTIVITY = '/dashboard/activity';
export const SETTINGS = '/dashboard/settings';
export const STYLE = '/dashboard/style.css';

const NAVIGATION = [
  [HOME, 'Who holds what'],
  [APPROVALS, 'Approvals'],
  [TASKS, 'Tasks'],
  [HANDOFFS, 'Handoffs'],
  [ACTIVITY, 'Activity'],
  [SETTINGS, 'Settings'],
] as const;

/** What a page for a member is made from. `form` is the session's form token. */
export interface View {
  status: StatusResponse;
  form: string;
}

// Whole pages.

export function page(title: string, main: Html, header: Html = html``): string {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - koalacode</title>
<link rel="stylesheet" href="${STYLE}">
</head>
<body>
<a class="skip" href="#main">Skip to the content</a>
${header}
<main id="main">
<h1 id="title">${title}</h1>
${main}
</main>
</body>
</html>
`.text;
}

export function memberPage(current: string, { status, form }: View, main: Html): string {
  const { room, me } = status;
  const title = NAVIGATION.find(([path]) => path === current)?.[1] ?? '';
  const header = html`<header>
<p><strong>${room.name}</strong></p>
${navigation('Pages', NAVIGATION, current)}
<form method="post" action="${SIGN_OUT}">
<p>Signed in as ${me.name} (${me.role})</p>
<input type="hidden" name="form" value="${form}">
<button type="submit">Sign out</button>
</form>
</header>`;
  return page(title, main, header);
}

// Parts of pages.

/** Links by address and name. The one to `current` is marked. */
export function navigation(
  label: string,
  links: readonly (readonly [path: string, name: string])[],
  current: string,
): Html {
  const items = links.map(([path, name]) =>
    path === current
      ? html`<li><a href="${path}" aria-current="page">${name}</a></li>`
      : html`<li><a href="${path}">${name}</a></li>`,
  );
  return html`<nav aria-label="${label}"><ul>${items}</ul></nav>`;
}

/** A path, a branch or a worktree. Its invisible characters are written out. */
export const place = (text: string): Html => html`<code>${visible(text)}</code>`;

export const paths = (items: readonly string[]): Html =>
  html`<ul>${items.map((item) => html`<li>${place(item)}</li>`)}</ul>`;

/** In UTC, as in the messages: the server doesn't know the reader's time zone. */
export const time = (at: Timestamp): Html =>
  html`<time datetime="${at}">${at.slice(11, 16)} UTC on ${at.slice(0, 10)}</time>`;

export const personIn = (person: HumanPrincipal): Id => person.slice('human:'.length);

/** The API names only active members: not someone who has left, or who hasn't joined yet. */
export const nameOf = (id: Id, { members }: StatusResponse): string =>
  members.find((member) => member.id === id)?.name ?? 'a member who is not active';

/** The person, and the agent when one acts for them. */
export function actor(principal: Principal, memberId: Id, status: StatusResponse): Html {
  const [kind, client] = principal.split(':');
  const name = nameOf(memberId, status);
  if (kind !== 'agent' && kind !== 'subagent') return html`${name}`;
  return html`${name} (${CLIENT_NAMES[client as AgentClient]})`;
}

export const capitalized = (word: string): string => word.slice(0, 1).toUpperCase() + word.slice(1);

export const OPERATIONS: Record<DestructiveOperation, string> = {
  'delete-files': 'delete files',
  'recursive-delete': 'delete folders with everything in them',
  'force-push': 'force push',
  'history-rewrite': 'rewrite the git history',
};
