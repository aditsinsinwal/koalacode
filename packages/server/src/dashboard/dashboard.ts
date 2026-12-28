/**
 * KC-130. KC-137. KC-139. The dashboard's requests: finds the page, checks who sent a form, and asks the API
 * (D-124, D-125, D-127).
 *
 * Reads and writes: the request and the response it is given, and the links and sessions. The room only
 * through the API's own checks and handlers.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import { type Failure, HTTP_STATUS, type RequestOf, type ResponseOf } from '@koalacode/core';

import type { Checks } from '../checks.ts';
import { setRetryAfter } from '../http.ts';
import { errorBody, type Refusal } from '../refusal.ts';
import { cookieHeader, readCookie, readForm } from './form.ts';
import * as lists from './lists.ts';
import * as pages from './pages.ts';
import * as parts from './parts.ts';
import { formToken, isSameSecret, type Sessions } from './sessions.ts';
import * as settings from './settings.ts';
import { STYLE_SHEET } from './style.ts';

const { HOME, SIGN_IN, SIGN_OUT, APPROVALS, TASKS, HANDOFFS, ACTIVITY, SETTINGS, STYLE } = parts;

/** On every answer (D-124, 9). */
const HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'Cross-Origin-Opener-Policy': 'same-origin',
} as const;

interface Reply {
  status: number;
  body: string;
  headers?: Record<string, string>;
}

/** A request for a page, from an address and with a scheme that are known. */
interface Visit {
  request: IncomingMessage;
  address: string;
  scheme: 'http' | 'https';
  query: URLSearchParams;
  /** From the path, as it was sent. */
  id: string;
}

/** Who has the browser. `tokenHash` is `null` when nobody is signed in. */
interface Session {
  address: string;
  tokenHash: string | null;
  form: string;
}

type Handler = (visit: Visit) => Reply | Promise<Reply>;
type Decision = RequestOf<'POST /v1/approvals/{id}/decision'>;

/** Compares the path as it was sent. */
export const isDashboard = ({ url = '' }: IncomingMessage): boolean =>
  /^\/dashboard(?:[/?]|$)/.test(url);

const redirect = (path: string, headers: Reply['headers'] = {}): Reply => ({
  status: 303,
  body: '',
  headers: { Location: path, ...headers },
});

const NOT_FOUND: Reply = {
  status: 404,
  body: pages.messagePage('Not found', {
    message: 'The dashboard has no such page.',
    next: 'Check the address, or go to the dashboard.',
  }),
};
const NOT_OURS: Reply = {
  status: 403,
  body: pages.messagePage('Not allowed', {
    message: 'This request did not come from a page of this dashboard, so nothing was changed.',
    next: 'Open the dashboard and do it there.',
  }),
};
const OLD_FORM: Reply = {
  status: 403,
  body: pages.messagePage('This page is too old', {
    message: 'It is from before you signed in, so nothing was changed.',
    next: 'Open the dashboard and try again.',
  }),
};
const BAD_LINK: Reply = { status: 401, body: pages.badLinkPage() };

const on = (
  path: string,
  handlers: Record<string, Handler>,
): [RegExp, ReadonlyMap<string, Handler>] => [
  new RegExp(`^${path}$`),
  new Map(Object.entries(handlers)),
];

export class Dashboard {
  readonly #checks: Checks;
  readonly #sessions: Sessions;
  readonly #paths: readonly [RegExp, ReadonlyMap<string, Handler>][];

  constructor(checks: Checks, sessions: Sessions) {
    this.#checks = checks;
    this.#sessions = sessions;
    this.#paths = [
      on(HOME, { GET: (visit) => this.#holding(visit) }),
      on(SIGN_IN, { GET: showSignIn, POST: (visit) => this.#signIn(visit) }),
      on(SIGN_OUT, { POST: (visit) => this.#signOut(visit) }),
      on(APPROVALS, { GET: (visit) => this.#approvals(visit) }),
      on(`${APPROVALS}/([^/]+)`, { POST: (visit) => this.#decide(visit) }),
      on(TASKS, { GET: (visit) => this.#tasks(visit) }),
      on(HANDOFFS, { GET: (visit) => this.#handoffs(visit) }),
      on(ACTIVITY, { GET: (visit) => this.#activity(visit) }),
      on(SETTINGS, {
        GET: (visit) => this.#settings(visit),
        POST: (visit) => this.#saveRetention(visit),
      }),
      on(STYLE, { GET: showStyle }),
    ];
  }

  /** Throws a `Refusal`, or any other error when something fails here, before it has sent anything. */
  async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    send(response, await this.#reply(request));
  }

  /** The page of a refusal, with the API's own words. */
  refuse(response: ServerResponse, { failure }: Refusal): void {
    setRetryAfter(response, failure);
    const body =
      failure.code === 'tokenInvalid'
        ? pages.signedOutPage()
        : pages.messagePage('That did not work', errorBody(failure));
    send(response, { status: statusOf(failure), body });
  }

  async #reply(request: IncomingMessage): Promise<Reply> {
    const { method = '', url = '', socket, headers } = request;
    const scheme = this.#checks.schemeOf(request);
    if (scheme === null) return NOT_OURS;
    const cut = url.indexOf('?');
    const path = cut === -1 ? url : url.slice(0, cut);
    const query = new URLSearchParams(cut === -1 ? '' : url.slice(cut));
    for (const [pattern, handlers] of this.#paths) {
      const match = pattern.exec(path);
      if (match === null) continue;
      const handler = handlers.get(method);
      if (handler === undefined) return notAllowed([...handlers.keys()]);
      // `schemeOf` has checked the one that was sent. A browser sends it with every form.
      if (method === 'POST' && headers.origin === undefined) return NOT_OURS;
      const { remoteAddress: address = '' } = socket;
      return handler({ request, address, scheme, query, id: match[1] ?? '' });
    }
    return NOT_FOUND;
  }

  #session({ request, address }: Visit): Session {
    const secret = readCookie(request);
    if (secret === null) return { address, tokenHash: null, form: '' };
    const tokenHash = this.#sessions.find(secret, this.#checks.now());
    return { address, tokenHash, form: formToken(secret) };
  }

  #holding(visit: Visit): Reply {
    const session = this.#session(visit);
    const status = this.#checks.ask(session, 'GET /v1/status');
    return { status: 200, body: pages.holdingPage({ status, form: session.form }) };
  }

  #approvals(visit: Visit): Reply {
    const session = this.#session(visit);
    const query = '?state=pending';
    const list = this.#checks.ask(session, 'GET /v1/approvals', { query });
    const status = this.#checks.ask(session, 'GET /v1/status');
    return { status: 200, body: pages.approvalsPage({ status, form: session.form }, list) };
  }

  #tasks(visit: Visit): Reply {
    const { view, list } = this.#list(visit, 'GET /v1/tasks');
    const older = olderPath(TASKS, visit, 'cursor', list.nextCursor);
    const page = { items: list.items, older };
    return { status: 200, body: lists.tasksPage(view, page, visit.query.get('state')) };
  }

  #handoffs(visit: Visit): Reply {
    const { view, list } = this.#list(visit, 'GET /v1/handoffs');
    const older = olderPath(HANDOFFS, visit, 'cursor', list.nextCursor);
    return { status: 200, body: lists.handoffsPage(view, { items: list.items, older }) };
  }

  #activity(visit: Visit): Reply {
    const { view, list } = this.#list(visit, 'GET /v1/events', { order: 'newest' });
    const last = list.more ? (list.items.at(-1)?.event_id ?? null) : null;
    const older = olderPath(ACTIVITY, visit, 'after', last);
    return { status: 200, body: lists.activityPage(view, { items: list.items, older }) };
  }

  /** The API gets the query as it was sent, and refuses a field that is also one of ours. */
  #list<E extends 'GET /v1/tasks' | 'GET /v1/handoffs' | 'GET /v1/events'>(
    visit: Visit,
    endpoint: E,
    own: Record<string, string> = {},
  ): { view: parts.View; list: ResponseOf<E> } {
    const session = this.#session(visit);
    const fields = [...visit.query, ...Object.entries({ ...own, limit: '50' })];
    const list = this.#checks.ask(session, endpoint, { query: `?${new URLSearchParams(fields)}` });
    const status = this.#checks.ask(session, 'GET /v1/status');
    return { view: { status, form: session.form }, list };
  }

  #settings(visit: Visit): Reply {
    const session = this.#session(visit);
    const status = this.#checks.ask(session, 'GET /v1/status');
    const isOwner = status.me.role === 'owner';
    const all = isOwner ? this.#checks.ask(session, 'GET /v1/settings') : null;
    return { status: 200, body: settings.settingsPage({ status, form: session.form }, all) };
  }

  /** Only `confirmed` with `yes` lets data be kept for less time. Anything else asks first. */
  async #saveRetention(visit: Visit): Promise<Reply> {
    const sent = await readForm(visit.request, settings.RETENTION_FIELDS);
    const session = this.#session(visit);
    if (isForeign(session, sent.form)) return OLD_FORM;
    const { retention: now } = this.#checks.ask(session, 'GET /v1/settings');
    const retention = settings.retentionIn(sent);
    if (sent.confirmed !== 'yes' && settings.isShorter(retention, now)) {
      const status = this.#checks.ask(session, 'GET /v1/status');
      const view = { status, form: session.form };
      return { status: 200, body: settings.confirmPage(view, sent, retention) };
    }
    this.#checks.ask(session, 'PATCH /v1/settings', { body: { retention } });
    return redirect(SETTINGS);
  }

  async #decide(visit: Visit): Promise<Reply> {
    const { form, decision } = await readForm(visit.request, ['form', 'decision']);
    const session = this.#session(visit);
    if (isForeign(session, form)) return OLD_FORM;
    // The API checks the decision like any other input.
    const body = { decision } as Decision;
    this.#checks.ask(session, 'POST /v1/approvals/{id}/decision', { id: visit.id, body });
    return redirect(APPROVALS);
  }

  async #signIn({ request, address, scheme }: Visit): Promise<Reply> {
    const { code } = await readForm(request, ['code']);
    this.#checks.countSignIn(address);
    const now = this.#checks.now();
    const tokenHash = this.#sessions.useLink(code, now);
    if (tokenHash === null || !this.#checks.isUsable(tokenHash)) return BAD_LINK;
    const before = readCookie(request);
    if (before !== null) this.#sessions.end(before);
    const secret = this.#sessions.start(tokenHash, now);
    return redirect(HOME, { 'Set-Cookie': cookieHeader(secret, scheme) });
  }

  async #signOut(visit: Visit): Promise<Reply> {
    const { form } = await readForm(visit.request, ['form']);
    const session = this.#session(visit);
    if (isForeign(session, form)) return OLD_FORM;
    const secret = readCookie(visit.request);
    if (secret === null || session.tokenHash === null) return redirect(HOME);
    this.#sessions.end(secret);
    return redirect(HOME, { 'Set-Cookie': cookieHeader(null, visit.scheme) });
  }
}

/** Whether a form is from another session than the one that sends it. */
const isForeign = ({ tokenHash, form }: Session, sent: string): boolean =>
  tokenHash !== null && !isSameSecret(sent, form);

/** The same page from the item after `last`, with the same filter. `null` when there is none. */
function olderPath(
  path: string,
  visit: Visit,
  field: 'cursor' | 'after',
  last: string | null,
): string | null {
  if (last === null) return null;
  const query = new URLSearchParams(visit.query);
  query.set(field, last);
  return `${path}?${query}`;
}

/** Says nothing about the code: whoever looks at a link must not learn whether it works. */
function showSignIn({ query }: Visit): Reply {
  const code = query.get('code') ?? '';
  if (!/^dash_[\w-]+$/.test(code)) return BAD_LINK;
  return { status: 200, body: pages.signInPage(code) };
}

const showStyle = (): Reply => ({
  status: 200,
  body: STYLE_SHEET,
  headers: { 'Content-Type': 'text/css; charset=utf-8' },
});

const notAllowed = (methods: string[]): Reply => ({
  status: 405,
  body: pages.messagePage('Not allowed', {
    message: 'This page does not work that way.',
    next: 'Open the dashboard and go on from there.',
  }),
  headers: { Allow: methods.join(', ') },
});

/** The API answers 400 for a body of any wrong kind. A browser can be told more exactly. */
function statusOf(failure: Failure): number {
  const isLarge = failure.code === 'invalidInput' && failure.params.problem === 'too-large';
  return isLarge ? 413 : HTTP_STATUS[failure.code];
}

function send(response: ServerResponse, { status, body, headers = {} }: Reply): void {
  response.statusCode = status;
  const type = { 'Content-Type': 'text/html; charset=utf-8' };
  for (const [name, value] of Object.entries({ ...HEADERS, ...type, ...headers })) {
    response.setHeader(name, value);
  }
  response.end(body);
}
