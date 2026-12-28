/**
 * KC-130. KC-137. KC-139. Shared by the dashboard's tests: a browser without JavaScript, which keeps the cookie and sends
 * forms, and a strict reader of HTML. Every answer is checked for what D-124 asks of all of them.
 */
import assert from 'node:assert/strict';
import { type IncomingMessage, request } from 'node:http';
import { request as requestSecure } from 'node:https';
import type { TestContext } from 'node:test';

import { describeFailure, type Failure, HTTP_STATUS, type Id, type Member } from '@koalacode/core';

import { newTeam } from './decide-helpers.ts';
import { at, dump } from './helpers.ts';
import {
  type Answer,
  call,
  joined,
  ok,
  type Person,
  type Room,
  type Running,
} from './http-helpers.ts';

/** D-124, 9. */
export const PAGE_HEADERS = {
  'content-security-policy':
    "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'referrer-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
  'cross-origin-opener-policy': 'same-origin',
} as const;
export const HOME = '/dashboard';
export const SIGN_IN = '/dashboard/sign-in';
export const SIGN_OUT = '/dashboard/sign-out';
export const APPROVALS = '/dashboard/approvals';
export const TASKS = '/dashboard/tasks';
export const HANDOFFS = '/dashboard/handoffs';
export const ACTIVITY = '/dashboard/activity';
export const SETTINGS = '/dashboard/settings';
export const STYLE = '/dashboard/style.css';

// Reading HTML.

export interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: (Element | string)[];
}

const VOID = ['meta', 'link', 'input', 'br', 'hr', 'wbr'];
const PART =
  /<\/([a-z][a-z0-9]*)>|<([a-z][a-z0-9]*)((?:\s+[a-z][a-z-]*(?:="[^"<]*")?)*)\s*\/?>|([^<]+)/gy;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decode = (text: string): string =>
  text.replace(/&(?:(amp|lt|gt|quot|apos)|#(\d+)|#x([\da-f]+));|&/gi, (all, name, digits, hex) => {
    assert.notEqual(all, '&', `an & that is not escaped: ${text}`);
    if (name !== undefined) return NAMED[name.toLowerCase()] ?? '';
    return String.fromCodePoint(digits === undefined ? Number.parseInt(hex, 16) : Number(digits));
  });

/** Accepts only HTML that closes every element and quotes every value, so nothing is left to a guess. */
export function parse(html: string): Element {
  const start = /^<!doctype html>/i.exec(html)?.[0] ?? assert.fail(`no doctype: ${html}`);
  const root: Element = { tag: '#root', attrs: {}, children: [] };
  const open = [root];
  let end = start.length;
  for (const [all, closed, opened, attrs = '', text] of html.slice(end).matchAll(PART)) {
    end += all.length;
    const parent = open.at(-1) ?? root;
    if (text !== undefined) parent.children.push(decode(text));
    else if (closed !== undefined) {
      assert.ok(open.length > 1 && parent.tag === closed, `</${closed}> closes <${parent.tag}>`);
      open.pop();
    } else if (opened !== undefined) {
      const pairs = [...attrs.matchAll(/([a-z-]+)(?:="([^"]*)")?/g)];
      const values = pairs.map(([, name = '', value = '']) => [name, decode(value)] as const);
      const element = { tag: opened, attrs: Object.fromEntries(values), children: [] };
      assert.equal(Object.keys(element.attrs).length, pairs.length, `an attribute twice: ${all}`);
      parent.children.push(element);
      if (!VOID.includes(opened)) open.push(element);
    }
  }
  assert.equal(end, html.length, `not HTML: ${html.slice(end, end + 80)}`);
  assert.deepEqual(open, [root], 'everything is closed');
  return root;
}

/** Every element inside, in the order of the page. */
export const all = (node: Element, ...tags: string[]): Element[] =>
  node.children.flatMap((child) => {
    if (typeof child === 'string') return [];
    return [
      ...(tags.length === 0 || tags.includes(child.tag) ? [child] : []),
      ...all(child, ...tags),
    ];
  });

/** For comparing: one line, without invisible characters and the backticks of a message. */
export const plain = (text: string): string =>
  text
    .replace(/[\p{Cf}`]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
const inner = (node: Element | string): string =>
  typeof node === 'string' ? node : node.children.map(inner).join('');
export const textOf = (node: Element): string => plain(inner(node));

/** The same with a space between elements, as someone reads it, and without the elements to leave out. */
export function wordsOf(node: Element, ...without: string[]): string {
  const words = (each: Element | string): string => {
    if (typeof each === 'string') return each;
    return without.includes(each.tag) ? ' ' : each.children.map(words).join(' ');
  };
  return plain(words(node));
}

/** The accessible name of a button, link or landmark. */
export function nameOf(root: Element, node: Element): string {
  const { 'aria-label': label, 'aria-labelledby': by } = node.attrs;
  if (by === undefined) return label === undefined ? textOf(node) : plain(label);
  return plain(
    by
      .split(' ')
      .map((id) => textOf(byId(root, id)))
      .join(' '),
  );
}
export const byId = (root: Element, id: string): Element =>
  all(root).find(({ attrs }) => attrs['id'] === id) ?? assert.fail(`nothing has the id ${id}`);

export const formsTo = ({ root }: Page, action: string): Element[] =>
  all(root, 'form').filter(({ attrs }) => attrs['action'] === action);

/** The cells of the page's table by column, or no rows when there is no table. */
export function table({ root }: Page): { heads: string[]; rows: Element[][] } {
  const [found, ...more] = all(root, 'table');
  assert.equal(more.length, 0, 'one table');
  if (found === undefined) return { heads: [], rows: [] };
  const [head = [], ...rows] = all(found, 'tr').map((row) => all(row, 'th', 'td'));
  return { heads: head.map(textOf), rows };
}

/** Each task, handoff or event of a list: a row, a list item or an article, outside the navigation. */
export function items({ root }: Page): Element[] {
  const inside = (node: Element): Element[] =>
    node.children.flatMap((child) => {
      if (typeof child === 'string' || ['nav', 'thead'].includes(child.tag)) return [];
      return ['tr', 'li', 'article'].includes(child.tag) ? [child] : inside(child);
    });
  return inside(all(root, 'main')[0] ?? assert.fail('no main'));
}

// The browser.

export interface Page {
  status: number;
  headers: Record<string, string>;
  cookies: string[];
  text: string;
  root: Element;
}

export interface Visit {
  method?: string;
  path: string;
  headers?: Record<string, string | undefined>;
  body?: string;
  /** The last byte of the body waits for this. */
  hold?: Promise<void>;
}

/** Where a server is reached. With `ca`, by HTTPS. */
export interface Site {
  port: number;
  origin: string;
  ca?: string;
}

const EMPTY: Element = { tag: '#root', attrs: {}, children: [] };

async function visit(site: Site, { method = 'GET', path, headers = {}, body, hold }: Visit) {
  const { hostname, host } = new URL(site.origin);
  const given = { Host: host, ...headers };
  const options = {
    ...{ host: '127.0.0.1', port: site.port, agent: false as const, method, path, timeout: 5000 },
    headers: Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)),
  };
  const { ca } = site;
  const sent =
    ca === undefined ? request(options) : requestSecure({ ...options, ca, servername: hostname });
  sent.on('timeout', () => sent.destroy(new Error('no answer in time')));
  const answered = new Promise<IncomingMessage>((done, fail) => {
    sent.on('response', done).on('error', fail);
  });
  if (hold !== undefined && body !== undefined) {
    sent.write(body.slice(0, -1));
    hold.then(() => sent.end(body.slice(-1)));
  } else sent.end(body);
  const response = await answered;
  let text = '';
  for await (const part of response.setEncoding('utf8')) text += part;
  const { 'set-cookie': cookies = [], ...rest } = response.headers;
  const flat = Object.fromEntries(Object.entries(rest).map(([name, value]) => [name, `${value}`]));
  return checked(`${method} ${path}`, response.statusCode ?? 0, flat, cookies, text);
}

/** What every answer of the dashboard has, and what no page of it may have. */
function checked(
  name: string,
  status: number,
  headers: Record<string, string>,
  cookies: string[],
  text: string,
): Page {
  const type = headers['content-type'] ?? '';
  assert.doesNotMatch(type, /json/, `${name}: not an answer of the dashboard: ${status} ${text}`);
  for (const [header, value] of Object.entries(PAGE_HEADERS)) {
    assert.equal(headers[header], value, `${name}: ${header}`);
  }
  const unwanted = Object.keys(headers).filter((each) => /^access-control-|^server$/.test(each));
  assert.deepEqual(unwanted, [], name);
  const page = { status, headers, cookies, text, root: EMPTY };
  if (name.startsWith('HEAD ') || status === 303) return page;
  if (name === `GET ${STYLE}`) {
    assert.match(type, /^text\/css; ?charset=utf-8$/i);
    return page;
  }
  assert.match(type, /^text\/html; ?charset=utf-8$/i, name);
  page.root = parse(text);
  for (const { tag, attrs } of all(page.root)) {
    assert.doesNotMatch(tag, /^(?:script|style|iframe|object|embed|base|img|svg)$/, name);
    for (const [attr, value] of Object.entries(attrs)) {
      assert.doesNotMatch(attr, /^(?:on.*|style|srcdoc|http-equiv)$/, name);
      if (!/^(?:href|src|action|formaction)$/.test(attr)) continue;
      assert.match(value, /^(?:\/dashboard(?:[/?].*)?|#[\w-]+)$/, `${name}: a URL in <${tag}>`);
    }
  }
  return page;
}

export class Browser {
  readonly site: Site;
  /** The value of the cookie. */
  cookie: string | undefined;
  readonly pages: Page[] = [];

  constructor(site: Site) {
    this.site = site;
  }

  async send(options: Visit): Promise<Page> {
    const cookie = this.cookie === undefined ? undefined : `koala_dashboard=${this.cookie}`;
    const page = await visit(this.site, {
      ...options,
      headers: { Cookie: cookie, ...options.headers },
    });
    for (const line of page.cookies) {
      this.cookie = /^koala_dashboard=([^;]+)/.exec(line)?.[1];
    }
    this.pages.push(page);
    return page;
  }

  get(path: string, headers: Visit['headers'] = {}): Promise<Page> {
    return this.send({ path, headers });
  }

  /** Sends a form as its own page would. `undefined` leaves a header out. */
  post(
    path: string,
    fields: Record<string, string> | string,
    headers: Visit['headers'] = {},
    hold?: Promise<void>,
  ): Promise<Page> {
    const body = typeof fields === 'string' ? fields : `${new URLSearchParams(fields)}`;
    const own = {
      Origin: this.site.origin,
      'Content-Type': 'application/x-www-form-urlencoded',
      ...('Transfer-Encoding' in headers ? {} : { 'Content-Length': `${Buffer.byteLength(body)}` }),
    };
    const held = hold === undefined ? {} : { hold };
    return this.send({ method: 'POST', path, body, headers: { ...own, ...headers }, ...held });
  }

  async signIn(code: string): Promise<void> {
    redirected(await this.post(SIGN_IN, { code }), HOME);
    assert.ok(this.cookie, 'a cookie');
  }

  /** The form token, which every page has in its form for signing out. */
  async token(): Promise<string> {
    const page = await this.get(HOME);
    assert.equal(page.status, 200, page.text);
    return fieldsOf(formsTo(page, SIGN_OUT)[0])['form'] ?? assert.fail('no form token');
  }

  /** Presses the button with this name in a form with this action. */
  press(page: Page, action: string, name: RegExp): Promise<Page> {
    const found = formsTo(page, action).flatMap((form) =>
      all(form, 'button')
        .filter((button) => name.test(nameOf(page.root, button)))
        .map((button) => ({ form, button })),
    );
    assert.equal(found.length, 1, `buttons like ${name} for ${action}`);
    const { form, button } = found[0] ?? assert.fail();
    assert.equal(form.attrs['method']?.toLowerCase(), 'post');
    assert.ok(['submit', undefined].includes(button.attrs['type']));
    const { name: field, value = '' } = button.attrs;
    const own = field === undefined ? {} : { [field]: value };
    return this.post(action, { ...fieldsOf(form), ...own });
  }
}

/** What a browser sends for a form that nobody has changed. */
export const fieldsOf = (form: Element = assert.fail('no such form')): Record<string, string> =>
  Object.fromEntries(
    all(form, 'input')
      .filter(({ attrs }) => attrs['type'] !== 'radio' || 'checked' in attrs)
      .map(({ attrs }) => [attrs['name'] ?? '', attrs['value'] ?? '']),
  );

export const browser = ({ port }: Pick<Running, 'port'>): Browser =>
  new Browser({ port, origin: `http://127.0.0.1:${port}` });

export const link = async (room: Room, { token }: Person) =>
  ok(await call(room, 'POST /v1/dashboard/links', { token, body: {} }));

export async function signedIn(room: Room, person: Person): Promise<Browser> {
  const web = browser(room);
  await web.signIn((await link(room, person)).code);
  return web;
}

/** A page that has to be there. */
export async function page(web: Browser, path: string): Promise<Page> {
  const answer = await web.get(path);
  assert.equal(answer.status, 200, `${path}: ${answer.text}`);
  return answer;
}

/** The team and the operator oli, one of each role by its name. */
export async function everyRole(t: TestContext) {
  const room = await newTeam(t);
  const oli = await joined(room, 'oli', 'operator');
  const people = { owner: room.owner, operator: oli, contributor: room.ben, viewer: room.kim };
  return { room, people };
}

// What tests expect.

export const failureIn = ({ body }: Answer): Failure =>
  'error' in body ? body.error : assert.fail('the API allows it');

export function redirected({ status, headers, text }: Page, path: string): void {
  assert.equal(status, 303, text);
  const { origin, pathname, search } = new URL(headers['location'] ?? '', 'http://room.example');
  assert.deepEqual([origin, pathname + search], ['http://room.example', path]);
}

/** The page of a refusal has the API's own words and status. */
export function refusedPage({ status, root }: Page, { code, params }: Failure, hint = ''): void {
  const { message, next } = describeFailure({ code, params } as Failure);
  assert.equal(status, HTTP_STATUS[code], hint);
  for (const each of [message, next]) assert.ok(textOf(root).includes(plain(each)), hint + each);
}

/** Refused as somebody who is not signed in, and told how to get a link. */
export function signedOut({ status, root }: Page, hint = ''): void {
  assert.equal(status, 401, hint);
  assert.match(textOf(root), /koala dashboard/, hint);
}

export async function changesNothing(room: Room, work: () => Promise<void>): Promise<void> {
  const before = dump(room.raw());
  await work();
  assert.deepEqual(dump(room.raw()), before);
}

/** Moves the server's clock to this many milliseconds after the first moment. */
export const moveToMs = (room: Room, ms: number): void => {
  room.clock.now = new Date(Date.parse(at(0)) + ms);
};

export const changeMember = (room: Room, { id }: Pick<Person, 'id'>, over: Partial<Member>): void =>
  room.store().write((tx) => tx.saveMember({ ...(tx.member(id) ?? assert.fail(id)), ...over }));

export const decisionPath = (id: Id): string => `${APPROVALS}/${id}`;
