/**
 * KC-130. KC-137. Pure. The pages for signing in, for who holds what and for approvals, and those that only say
 * something (D-124, 11).
 *
 * Reads: only its arguments.
 */
import {
  type ActionClass,
  type Approval,
  decidableIn,
  type Id,
  type Lease,
  type Message,
  type Page,
  type StatusResponse,
} from '@koalacode/core';

import { type Html, html } from './html.ts';
import {
  APPROVALS,
  actor,
  capitalized,
  HOME,
  memberPage,
  nameOf,
  OPERATIONS,
  page,
  paths,
  personIn,
  SIGN_IN,
  time,
  type View,
} from './parts.ts';

const NEW_LINK = "Run `koala dashboard` in the project's folder and open the link it prints.";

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

/** Shows what is between backticks as code. */
const withCode = (text: string): Html[] =>
  text
    .split('`')
    .map((part, index) => (index % 2 === 1 ? html`<code>${part}</code>` : html`${part}`));

const asker = ({ requestedBy, onBehalfOf }: Approval, status: StatusResponse): Html =>
  actor(requestedBy, personIn(onBehalfOf), status);

const leaseState = ({ state, reservedFor }: Lease, status: StatusResponse): string =>
  reservedFor === null
    ? capitalized(state)
    : `${capitalized(state)}, kept for ${nameOf(reservedFor, status)}`;

type SubjectOf<C extends ActionClass> = Extract<Approval['subject'], { actionClass: C }>;
const SUBJECTS: {
  [C in ActionClass]: (subject: SubjectOf<C>, status: StatusResponse) => Html;
} = {
  destructive: ({ operation, paths: affected }) =>
    html`${capitalized(OPERATIONS[operation])}${affected === null ? '. The paths are unknown.' : paths(affected)}`,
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
