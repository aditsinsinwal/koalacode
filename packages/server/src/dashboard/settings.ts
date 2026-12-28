/**
 * KC-139. Pure. The page of the room's settings, the form for how long data is kept, and what that form means
 * (D-127).
 *
 * Reads: only its arguments.
 */
import {
  ACTION_CLASSES,
  type ActionClass,
  type FailMode,
  LIMITS,
  RETENTION_DAY_CHOICES,
  type Retention,
  type RetentionSettings,
  type Role,
  type RoomSettings,
} from '@koalacode/core';

import { type Html, html } from './html.ts';
import { memberPage, paths, SETTINGS, type View } from './parts.ts';

/** Every form sends all of them. */
export const RETENTION_FIELDS = [
  'form',
  'events',
  'events-days',
  'content',
  'content-days',
  'confirmed',
] as const;
export type RetentionForm = Record<(typeof RETENTION_FIELDS)[number], string>;

const KINDS = ['events', 'content'] as const;
type Kind = (typeof KINDS)[number];
const NAMES: Record<Kind, string> = {
  events: 'Activity',
  content: 'Decisions, tasks, handoffs, nudges and earlier goals',
};

const DAY_CHOICES = `${RETENTION_DAY_CHOICES.slice(0, -1).join(', ')} or ${RETENTION_DAY_CHOICES.at(-1)}`;

/** Goes away with KC-120, which deletes old data. */
const NOT_YET = html`<p>This version of koalacode doesn't delete old data yet. It keeps this choice for the version that does.</p>`;
/** So does its first sentence. */
const WARNING =
  "This version of koalacode doesn't delete old data yet. The version that does will delete what is older, and nobody can bring it back.";

// What a form means.

/** The API checks the result. So what isn't a number stays as it was sent, and gets refused there. */
export const retentionIn = (form: RetentionForm): RetentionSettings => ({
  events: choice(form.events, form['events-days']),
  content: choice(form.content, form['content-days']),
});

function choice(keep: string, days: string): Retention {
  // Without this choice, the number is only what the page already had in its field.
  if (keep !== 'days') return { keep } as Retention;
  return { keep, days: /^\d{1,9}$/.test(days) ? Number(days) : days } as Retention;
}

/** Whether something would be kept for less time than now. Not when the API refuses either value. */
export function isShorter(next: RetentionSettings, now: RetentionSettings): boolean {
  const days = (kept: Retention) => (kept.keep === 'days' ? kept.days : Number.POSITIVE_INFINITY);
  return (
    KINDS.every((kind) => isAllowed(next[kind])) &&
    KINDS.some((kind) => days(next[kind]) < days(now[kind]))
  );
}

/** What was sent may still be any text. */
function isAllowed(sent: Retention): boolean {
  if (sent.keep !== 'days') return sent.keep === 'until-deleted';
  const { min, max } = LIMITS.retentionDays;
  return typeof sent.days === 'number' && sent.days >= min && sent.days <= max;
}

// Pages.

/** `settings` is `null` for someone who isn't the owner. */
export function settingsPage(view: View, settings: RoomSettings | null): string {
  const { retention } = view.status;
  const kept = html`<section aria-labelledby="kept">
<h2 id="kept">How long data is kept</h2>
${NOT_YET}
${settings === null ? html`${list(retention)}<p>Only the owner can change this.</p>` : retentionForm(view, settings.retention)}
</section>`;
  return memberPage(SETTINGS, view, html`${kept}${settings === null ? '' : others(settings)}`);
}

/** Asked before data is kept for less time, because what gets deleted can't come back. */
export function confirmPage(view: View, sent: RetentionForm, next: RetentionSettings): string {
  const fields = RETENTION_FIELDS.map((name) => {
    const value = { ...sent, form: view.form, confirmed: 'yes' }[name];
    return html`<input type="hidden" name="${name}" value="${value}">`;
  });
  return memberPage(
    SETTINGS,
    view,
    html`<section aria-labelledby="sure">
<h2 id="sure">Keep data for less time?</h2>
<p>Nothing has changed yet. ${WARNING}</p>
<h3>Now</h3>
${list(view.status.retention)}
<h3>After the change</h3>
${list(next)}
<form class="stack" method="post" action="${SETTINGS}">
${fields}
<div><button type="submit" class="main">Keep data for less time</button></div>
</form>
<p><a href="${SETTINGS}">Go back without changing anything</a></p>
</section>`,
  );
}

const length = (kept: Retention): string => {
  if (kept.keep === 'until-deleted') return 'Until the owner deletes it';
  return kept.days === 1 ? '1 day' : `${kept.days} days`;
};

const terms = (items: readonly (readonly [string, string | Html])[]): Html =>
  html`<dl>${items.map(([name, value]) => html`<div><dt>${name}</dt><dd>${value}</dd></div>`)}</dl>`;

const list = (retention: RetentionSettings): Html =>
  terms(KINDS.map((kind) => [NAMES[kind], length(retention[kind])]));

function retentionForm({ form }: View, retention: RetentionSettings): Html {
  return html`<form class="stack" method="post" action="${SETTINGS}">
<input type="hidden" name="form" value="${form}">
<input type="hidden" name="confirmed" value="no">
${KINDS.map((kind) => choices(kind, retention[kind]))}
<div><button type="submit" class="main">Save</button></div>
</form>`;
}

function choices(kind: Kind, kept: Retention): Html {
  const { min, max } = LIMITS.retentionDays;
  const isDays = kept.keep === 'days';
  const radio = (value: Retention['keep'], label: string) => {
    const id = `${kind}-keep-${value}`;
    const checked = value === kept.keep ? html` checked` : '';
    return html`<div><input type="radio" id="${id}" name="${kind}" value="${value}"${checked}> <label for="${id}">${label}</label></div>`;
  };
  const days = `${kind}-days`;
  return html`<fieldset>
<legend>${NAMES[kind]}</legend>
${radio('days', 'For a number of days')}
<div><label for="${days}">Days</label> <input type="number" id="${days}" name="${days}" min="${min}" max="${max}" value="${isDays ? kept.days : ''}" aria-describedby="${days}-hint">
<p id="${days}-hint">From ${min} to ${max}, such as ${DAY_CHOICES}.</p></div>
${radio('until-deleted', 'Until I delete it')}
</fieldset>`;
}

const FAIL_MODES: Record<FailMode, string> = {
  closed: 'Nothing may run',
  'open-reads': 'Agents may read, but not edit or run commands',
  open: 'Everything may run, and is reported later',
};
const ACTIONS: Record<ActionClass, string> = {
  destructive: 'Deleting files and rewriting history',
  'protected-path': 'Changing protected files',
  'lease-break': 'Taking away a claim',
  'role-change': 'Changing a role',
};

const roles = (list: readonly Role[]): string => (list.length === 0 ? 'nobody' : list.join(', '));

function others(settings: RoomSettings): Html {
  const { roomName, failMode, protectedPaths, approvalPolicy, briefTokenBudget } = settings;
  return html`<section aria-labelledby="others">
<h2 id="others">Other settings</h2>
<p>Only you see all of these. This page can't change them yet.</p>
${terms([
  ['Name of the room', roomName],
  ["When the server can't be reached", FAIL_MODES[failMode]],
  ['Length of a brief', `At most ${briefTokenBudget} tokens`],
  ['Protected files', protectedPaths.length === 0 ? 'None' : paths(protectedPaths)],
])}
<h3>Approvals</h3>
${terms(
  ACTION_CLASSES.map((action) => {
    const { requiredFor, approvers } = approvalPolicy[action];
    return [ACTIONS[action], `Needed for: ${roles(requiredFor)}. Decided by: ${roles(approvers)}.`];
  }),
)}
</section>`;
}
