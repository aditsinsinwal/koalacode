/**
 * KC-130. Pure. The dashboard's pages: data in, HTML out (D-124, 11).
 *
 * Reads: only its arguments.
 */
import {
  type ActionClass,
  type AgentClient,
  type Approval,
  CLIENT_NAMES,
  type DestructiveOperation,
  decidableIn,
  type Id,
  type Lease,
  type Message,
  type Page,
  type Principal,
  type StatusResponse,
  type Timestamp,
} from '@koalacode/core';

import { type Html, html, visible } from './html.ts';

export const HOME = '/dashboard';
export const SIGN_IN = '/dashboard/sign-in';
export const SIGN_OUT = '/dashboard/sign-out';
export const APPROVALS = '/dashboard/approvals';
export const STYLE = '/dashboard/style.css';

const NAVIGATION = [
  [HOME, 'Who holds what'],
  [APPROVALS, 'Approvals'],
] as const;

/** What a page for a member is made from. `form` is the session's form token. */
export interface View {
  status: StatusResponse;
  form: string;
}

const NEW_LINK = "Run `koala dashboard` in the project's folder and open the link it prints.";

// Whole pages.

function page(title: string, main: Html, header: Html = html``): string {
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

function memberPage(current: string, { status, form }: View, main: Html): string {
  const { room, me } = status;
  const title = NAVIGATION.find(([path]) => path === current)?.[1] ?? '';
  const links = NAVIGATION.map(([path, name]) =>
    path === current
      ? html`<li><a href="${path}" aria-current="page">${name}</a></li>`
      : html`<li><a href="${path}">${name}</a></li>`,
  );
  const header = html`<header>
<p><strong>${room.name}</strong></p>
<nav aria-label="Pages"><ul>${links}</ul></nav>
<form method="post" action="${SIGN_OUT}">
<p>Signed in as ${me.name} (${me.role})</p>
<input type="hidden" name="form" value="${form}">
<button type="submit">Sign out</button>
</form>
</header>`;
  return page(title, main, header);
}

/** A page that only says something. `back` adds a way to go on. */
export const messagePage = (title: string, { message, next }: Message, back = true): string =>
  page(
    title,
    html`<p>${withCode(message)}</p>
<p>${withCode(next)}</p>
${back ? html`<p><a href="${HOME}">Go to the dashboard</a></p>` : ''}`,
  );

export const signedOutPage = (): string =>
  messagePage('Signed out', { message: 'You are not signed in.', next: NEW_LINK }, false);

export const badLinkPage = (): string =>
  messagePage(
    'This link does not work',
    { message: 'It has ended or was already used.', next: NEW_LINK },
    false,
  );

export const signInPage = (code: string): string =>
  page(
    'Sign in',
    html`<p>This signs this browser in to the room for up to 12 hours.</p>
<form method="post" action="${SIGN_IN}">
<input type="hidden" name="code" value="${code}">
<button type="submit" class="main">Sign in</button>
</form>`,
  );

export function holdingPage(view: View): string {
  const { leases } = view.status;
  const rows = leases.map(
    (lease) => html`<tr>
<th scope="row">${actor(lease.holder, lease.memberId, view.status)}</th>
<td>${paths(lease.globs)}</td>
<td>${leaseState(lease, view.status)}</td>
<td>${time(lease.expiresAt)}</td>
</tr>`,
  );
  const main =
    leases.length === 0
      ? html`<p>Nobody holds any files. Everything is free to claim.</p>`
      : table(['Holder', 'Paths', 'State', 'Ends'], rows);
  return memberPage(HOME, view, main);
}

export function approvalsPage(view: View, { items, nextCursor }: Page<Approval>): string {
  const mine = new Set(decidableIn(view.status).map(({ id }) => id));
  // The buttons come before the end, so that a narrow screen shows them without scrolling.
  const rows = items.map(
    (approval) => html`<tr>
<th scope="row" id="who-${approval.id}">${asker(approval, view.status)}</th>
<td id="what-${approval.id}">${subject(approval, view.status)}</td>
<td>${mine.has(approval.id) ? decision(approval.id, view.form) : 'Someone else decides this'}</td>
<td>${time(approval.expiresAt)}</td>
</tr>`,
  );
  const more = html`<p>There are more. This page shows the newest ${items.length}, and the others follow when these are decided.</p>`;
  const main =
    items.length === 0
      ? html`<p>Nothing is waiting for approval.</p>`
      : html`${nextCursor === null ? '' : more}${table(['Asked by', 'What', 'Decision', 'Ends'], rows)}`;
  return memberPage(APPROVALS, view, main);
}

// Parts of pages.

/** On a narrow screen the table scrolls by itself, also with the keyboard. */
const table = (heads: readonly string[], rows: readonly Html[]): Html =>
  html`<div class="table" role="region" aria-labelledby="title" tabindex="0">
<table>
<thead><tr>${heads.map((head) => html`<th scope="col">${head}</th>`)}</tr></thead>
<tbody>${rows}</tbody>
</table>
</div>`;

/** The name of a button is its word, then what is asked and who asks. */
function decision(id: Id, form: string): Html {
  const button = (value: string, word: string) =>
    html`<button type="submit" name="decision" value="${value}" id="${value}-${id}" aria-labelledby="${value}-${id} what-${id} who-${id}">${word}</button>`;
  return html`<form method="post" action="${APPROVALS}/${id}">
<input type="hidden" name="form" value="${form}">
${button('approved', 'Approve')}
${button('denied', 'Deny')}
</form>`;
}

const paths = (items: readonly string[]): Html =>
  html`<ul>${items.map((item) => html`<li><code>${visible(item)}</code></li>`)}</ul>`;

/** In UTC, as in the messages: the server doesn't know the reader's time zone. */
const time = (at: Timestamp): Html =>
  html`<time datetime="${at}">${at.slice(11, 16)} UTC on ${at.slice(0, 10)}</time>`;

/** Shows what is between backticks as code. */
const withCode = (text: string): Html[] =>
  text
    .split('`')
    .map((part, index) => (index % 2 === 1 ? html`<code>${part}</code>` : html`${part}`));

const nameOf = (id: Id, { members }: StatusResponse): string =>
  members.find((member) => member.id === id)?.name ?? 'a former member';

/** The person, and the agent when one acts for them. */
function actor(principal: Principal, memberId: Id, status: StatusResponse): Html {
  const [kind, client] = principal.split(':');
  const name = nameOf(memberId, status);
  if (kind !== 'agent' && kind !== 'subagent') return html`${name}`;
  return html`${name} (${CLIENT_NAMES[client as AgentClient]})`;
}

const asker = ({ requestedBy, onBehalfOf }: Approval, status: StatusResponse): Html =>
  actor(requestedBy, onBehalfOf.slice('human:'.length), status);

const leaseState = ({ state, reservedFor }: Lease, status: StatusResponse): string =>
  reservedFor === null
    ? capitalized(state)
    : `${capitalized(state)}, kept for ${nameOf(reservedFor, status)}`;

const capitalized = (word: string): string => word.slice(0, 1).toUpperCase() + word.slice(1);

const OPERATIONS: Record<DestructiveOperation, string> = {
  'delete-files': 'Delete files',
  'recursive-delete': 'Delete folders with everything in them',
  'force-push': 'Force push',
  'history-rewrite': 'Rewrite the git history',
};

type SubjectOf<C extends ActionClass> = Extract<Approval['subject'], { actionClass: C }>;
const SUBJECTS: {
  [C in ActionClass]: (subject: SubjectOf<C>, status: StatusResponse) => Html;
} = {
  destructive: ({ operation, paths: affected }) =>
    html`${OPERATIONS[operation]}${affected === null ? '. The paths are unknown.' : paths(affected)}`,
  'protected-path': ({ paths: affected }) => html`Change protected files${paths(affected)}`,
  'lease-break': ({ leaseId }, status) => {
    const lease = status.leases.find(({ id }) => id === leaseId);
    if (lease === undefined) return html`Take away a claim that has already ended`;
    return html`Take away the claim of ${nameOf(lease.memberId, status)}${paths(lease.globs)}`;
  },
  'role-change': ({ memberId, role }, status) =>
    html`Change the role of ${nameOf(memberId, status)} to ${role}`,
};

function subject({ subject: asked }: Approval, status: StatusResponse): Html {
  // The key and the subject belong together, which the types can't follow.
  const show = SUBJECTS[asked.actionClass] as (subject: object, status: StatusResponse) => Html;
  return show(asked, status);
}
