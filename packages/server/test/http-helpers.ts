/**
 * KC-111. Shared by the server's tests: a server on loopback with a store of its own, a clock and ticks
 * that only the test moves, and calls whose answers are checked for what every answer has in common.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { type IncomingMessage, request, Server } from 'node:http';
import { connect as connectSocket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';

import {
  API_VERSION,
  describeFailure,
  type Endpoint,
  type ErrorParams,
  type Failure,
  HTTP_STATUS,
  type Id,
  type InputProblem,
  type RequestOf,
  type ResponseOf,
  type Role,
  type RoomEvent,
  verifyChain,
} from '@koalacode/core';

import { type LogEntry, type RunningServer, startServer } from '../src/index.ts';
import type { Store } from '../src/store/store.ts';
import { allEvents, at, connect, opened, SETTINGS } from './helpers.ts';

export type StartOptions = Parameters<typeof startServer>[0];

export const HOUR = 3600;
/** Seconds that an invite lasts. */
export const INVITE = 72 * HOUR;

/** The specification says `bad-format`. The contract also has `not-json`, so it is written once, here. */
export const NOT_JSON: InputProblem = 'bad-format';

// What node:http does not let a test see from outside.

/** Every server that has started to listen in this process, the last one last. */
export const listening: Server[] = [];
/** Makes a request look as if it came from the address in this header. */
export const FROM = 'x-test-address';

const { emit } = Server.prototype;
Server.prototype.emit = function (this: Server, name: string | symbol, ...args: unknown[]) {
  if (name === 'listening') listening.push(this);
  if (name === 'request') {
    const { headers, socket } = args[0] as IncomingMessage;
    const value = headers[FROM];
    // Without the header, the socket's own address shows again.
    Reflect.deleteProperty(socket, 'remoteAddress');
    if (value !== undefined) {
      Object.defineProperty(socket, 'remoteAddress', { value, configurable: true });
    }
  }
  return Reflect.apply(emit, this, [name, ...args]) as boolean;
} as typeof emit;

// The server under test.

export interface Running {
  file: string;
  server: RunningServer;
  port: number;
  clock: { now: Date; broken: boolean };
  /** Unless `frozen`, a minute passes each time the server looks, so no request limit is ever met. */
  ticks: { now: number; frozen: boolean };
  log: LogEntry[];
  /** Every answer that `call` and `raw` got. */
  answers: Answer[];
  /** A second store on the same file. */
  store: () => Store;
  /** A connection to the same file, for SQL that goes past the store. */
  raw: () => DatabaseSync;
  /** Closes the server and starts another one on the same file. */
  restart: () => Promise<void>;
}

/** Says in the clock's error what may never come out of the server. */
export const CLOCK_ERROR = 'wombat-detail';

export async function started(options: StartOptions): Promise<RunningServer> {
  const result = await startServer(options);
  if (!result.ok) assert.fail(`did not start: ${result.code}`);
  return result.value;
}

/** A folder that is removed after the test, once `close` has run. */
export function folderFor(t: TestContext, close: () => unknown = () => {}): string {
  const folder = mkdtempSync(join(tmpdir(), 'kc111-'));
  t.after(async () => {
    await close();
    rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}

export async function newServer(
  t: TestContext,
  over: Partial<StartOptions> = {},
): Promise<Running> {
  const closing: (() => unknown)[] = [];
  const folder = folderFor(t, async () => {
    for (const close of closing) await close();
  });
  const file = join(folder, 'room.db');
  const clock = { now: new Date(at(0)), broken: false };
  const ticks = { now: 1000, frozen: false };
  const log: LogEntry[] = [];
  const start = async () => {
    const server = await started({
      file,
      clock: () => {
        if (clock.broken) throw new Error(CLOCK_ERROR);
        return clock.now;
      },
      ticks: () => {
        if (!ticks.frozen) ticks.now += 60_000;
        return ticks.now;
      },
      log: (entry) => log.push(entry),
      ...over,
    });
    closing.push(() => server.close());
    return server;
  };
  let store: Store | undefined;
  let raw: DatabaseSync | undefined;
  const server = await start();
  const room: Running = {
    file,
    server,
    port: Number(new URL(server.url).port),
    clock,
    ticks,
    log,
    answers: [],
    store: () => {
      if (store === undefined) {
        const second = opened(file, () => clock.now);
        closing.push(() => second.close());
        store = second;
      }
      return store;
    },
    raw: () => {
      if (raw === undefined) {
        const second = connect(file);
        closing.push(() => second.close());
        raw = second;
      }
      return raw;
    },
    restart: async () => {
      await room.server.close();
      room.server = await start();
      room.port = Number(new URL(room.server.url).port);
    },
  };
  return room;
}

// Calls.

/** Milliseconds after which an answer no longer comes. A good server needs a few. */
const DEADLINE = 3000;

export interface Answer<E extends Endpoint = Endpoint> {
  status: number;
  headers: Record<string, string>;
  text: string;
  body: ResponseOf<E> | { error: Failure & { message: string; next: string } };
}

type HeaderValues = Record<string, string | undefined>;

export interface CallOptions<E extends Endpoint = Endpoint> {
  token?: string;
  body?: RequestOf<E>;
  /** Takes the place of `{id}` in the path. */
  id?: Id;
  query?: string;
  /** `undefined` leaves a header out. */
  headers?: HeaderValues;
}

function headersFor(token: string | undefined, hasBody: boolean, over: HeaderValues = {}) {
  const all: HeaderValues = {
    'Koala-Version': API_VERSION,
    'Koala-Client': 'cli',
    ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    ...over,
  };
  return Object.fromEntries(
    Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

/** One request with `fetch`, as a client would send it. */
export async function call<E extends Endpoint>(
  room: Pick<Running, 'server' | 'answers'>,
  endpoint: E,
  { token, body, id = 'x_1', query = '', headers }: CallOptions<E> = {},
): Promise<Answer<E>> {
  const [method = '', path = ''] = endpoint.split(' ');
  const hasBody = body !== undefined && body !== null;
  let response: Response;
  let text: string;
  try {
    response = await fetch(room.server.url + path.replace('{id}', id) + query, {
      method,
      headers: headersFor(token, hasBody, headers),
      signal: AbortSignal.timeout(DEADLINE),
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
    });
    text = await response.text();
  } catch (error) {
    assert.fail(`${endpoint}: no answer: ${(error as Error).cause ?? error}`);
  }
  return keep(room, response.status, Object.fromEntries(response.headers), text) as Answer<E>;
}

/**
 * For requests with node:http, which would otherwise use an agent. The guard that keeps tests off the
 * network throws on the options of an agent (`scripts/test-setup/no-network.mjs`).
 */
export const direct = (port: number) => ({
  createConnection: () => connectSocket(port, '127.0.0.1'),
});

/** Fails as an assertion when `work` takes too long. A timeout of the test itself says less. */
export async function within<T>(work: Promise<T>, hint: string, ms = DEADLINE): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => {
      fail(new assert.AssertionError({ message: `${hint}: nothing after ${ms} ms` }));
    }, ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export interface RawOptions {
  method?: string;
  path: string;
  token?: string;
  headers?: HeaderValues;
  /** With a list, the request has no Content-Length and is sent in chunks. */
  body?: string | Buffer | string[];
  /** Leaves the request unfinished. */
  unfinished?: boolean;
  /** The last byte of the body waits for this. */
  hold?: Promise<void>;
}

/** One request with node:http, for what `fetch` does not send. */
export async function raw(
  room: Pick<Running, 'port' | 'answers'>,
  { method = 'POST', path, token, headers, body, unfinished = false, hold }: RawOptions,
): Promise<Answer> {
  const { response, text } = await new Promise<{ response: IncomingMessage; text: string }>(
    (done, fail) => {
      const sent = request({
        ...direct(room.port),
        port: room.port,
        method,
        path,
        headers: headersFor(token, body !== undefined, {
          ...(typeof body === 'string' || Buffer.isBuffer(body)
            ? { 'Content-Length': String(Buffer.byteLength(body)) }
            : {}),
          ...headers,
        }),
      });
      const timer = setTimeout(() => sent.destroy(new Error(`${DEADLINE} ms`)), DEADLINE);
      sent.on('close', () => clearTimeout(timer));
      sent.on('error', fail);
      sent.on('response', (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (part: string) => {
          text += part;
        });
        response.on('error', fail);
        response.on('end', () => {
          done({ response, text });
          if (unfinished) sent.destroy();
        });
      });
      if (hold !== undefined && typeof body === 'string') {
        sent.write(body.slice(0, -1));
        hold.then(() => sent.end(body.slice(-1)));
        return;
      }
      if (Array.isArray(body)) for (const part of body) sent.write(part);
      else if (body !== undefined) sent.write(body);
      if (unfinished) sent.flushHeaders();
      else sent.end();
    },
  ).catch((error) => assert.fail(`${method} ${path}: no answer: ${error}`));
  const answered = Object.entries(response.headers).map(([name, value]) => [name, String(value)]);
  return keep(room, response.statusCode ?? 0, Object.fromEntries(answered), text, method);
}

/**
 * Sends requests that end in the same moment, so the server has all of them before it can go on with
 * one. With `fetch`, one is often done before the next one arrives.
 */
export function atOnce(
  requests: {
    room: Pick<Running, 'port' | 'answers'>;
    path: string;
    token?: string;
    body: object;
  }[],
): Promise<Answer[]> {
  const hold = new Promise<void>((done) => {
    setTimeout(done, 50);
  });
  return Promise.all(
    requests.map(({ room, body, ...rest }) =>
      raw(room, { ...rest, body: JSON.stringify(body), hold }),
    ),
  );
}

/** Sends these exact bytes and returns everything that comes back until the server ends. */
export function exchange(port: number, bytes: string): Promise<string> {
  return new Promise((done) => {
    let text = '';
    const socket = connectSocket(port, '127.0.0.1', () => socket.write(bytes));
    const timer = setTimeout(() => socket.destroy(), DEADLINE);
    socket.setEncoding('utf8');
    socket.on('data', (part: string) => {
      text += part;
    });
    // A reset after the answer is no problem.
    socket.on('error', () => {});
    socket.on('close', () => {
      clearTimeout(timer);
      done(text);
    });
  });
}

/** The same, for one request whose answer has to be a normal one. */
export async function exchanged(room: Running, bytes: string): Promise<Answer> {
  const text = await exchange(room.port, bytes);
  const [head = '', ...rest] = text.split('\r\n\r\n');
  const [status = '', ...lines] = head.split('\r\n');
  const headers = lines.map((line) => {
    const [name = '', ...value] = line.split(': ');
    return [name.toLowerCase(), value.join(': ')];
  });
  return keep(room, Number(status.split(' ')[1]), Object.fromEntries(headers), rest.join(''));
}

/** Checks what every answer has in common. */
function keep(
  room: Pick<Running, 'answers'>,
  status: number,
  headers: Record<string, string>,
  text: string,
  method = '',
): Answer {
  assert.match(headers['content-type'] ?? '', /^application\/json; ?charset=utf-8$/i);
  assert.equal(headers['cache-control'], 'no-store');
  assert.equal(headers['x-content-type-options'], 'nosniff');
  const unwanted = /^access-control-|^server$|^x-powered-by$|version/;
  assert.deepEqual(
    Object.keys(headers).filter((name) => unwanted.test(name)),
    [],
  );
  let body = {} as Answer['body'];
  // An answer to HEAD never has a body.
  if (method !== 'HEAD') {
    try {
      body = JSON.parse(text) as Answer['body'];
    } catch {
      assert.fail(`not JSON: ${text}`);
    }
    checkError(status, headers, body);
  }
  const answer = { status, headers, text, body };
  room.answers.push(answer);
  return answer;
}

function checkError(status: number, headers: Record<string, string>, body: Answer['body']) {
  if (status === 200) return assert.equal('error' in body, false);
  assert.deepEqual(Object.keys(body), ['error']);
  assert.ok('error' in body);
  const { message, next, ...failure } = body.error;
  assert.deepEqual(Object.keys(failure).sort(), ['code', 'params']);
  assert.equal(status, HTTP_STATUS[failure.code]);
  assert.deepEqual({ message, next }, describeFailure(failure as Failure));
  if (failure.code !== 'rateLimited') return assert.equal(headers['retry-after'], undefined);
  const { retryAfterSeconds } = failure.params;
  assert.ok(Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds >= 1);
  assert.equal(headers['retry-after'], String(retryAfterSeconds));
}

/** The body of a success. */
export function ok<E extends Endpoint>(answer: Answer<E>): ResponseOf<E> {
  assert.equal(answer.status, 200, answer.text);
  return answer.body as ResponseOf<E>;
}

export function refused(answer: Answer, failure: Failure, hint = ''): void {
  const { code, params } = failure;
  const error = 'error' in answer.body ? answer.body.error : null;
  assert.deepEqual({ code: error?.code, params: error?.params }, { code, params }, hint);
}

/** For a refusal whose parameters the specification leaves open. */
export function refusedAs(answer: Answer, code: Failure['code'], hint = ''): void {
  assert.equal('error' in answer.body ? answer.body.error.code : answer.text, code, hint);
}

export const invalid = (field: string | null, problem: InputProblem): Failure => ({
  code: 'invalidInput',
  params: { field, problem },
});
export const badToken = (reason: ErrorParams['tokenInvalid']['reason']): Failure => ({
  code: 'tokenInvalid',
  params: { reason },
});
export const noItem: Failure = { code: 'notFound', params: { what: 'item' } };
export const noEndpoint: Failure = { code: 'notFound', params: { what: 'endpoint' } };
export const slowDown = (retryAfterSeconds: number): Failure => ({
  code: 'rateLimited',
  params: { retryAfterSeconds },
});
/** What an endpoint of a later task answers once a request has passed every check. */
export const notYet: Failure = {
  code: 'roomUnreachable',
  params: { reason: 'server-error', failMode: SETTINGS.failMode },
};

/** The failure in an answer of core. */
export function failureOf(result: { ok: true } | ({ ok: false } & Failure)): Failure {
  assert.ok(!result.ok, 'core accepts it');
  const { code, params } = result;
  return { code, params } as Failure;
}

// A room and its people, all through the API.

/** 32 random-looking bytes behind a prefix. Assembled, because the repository scan exempts no file. */
export const secret = (prefix: 'kc' | 'inv' | 'setup', fill = 'Q'): string =>
  `${prefix}_${fill.repeat(42)}A`;

export interface Person {
  id: Id;
  token: string;
}
export type Room = Running & { owner: Person };

/** A server with a room that `sam` owns. */
export async function newRoom(t: TestContext, over: Partial<StartOptions> = {}): Promise<Room> {
  const running = await newServer(t, over);
  const { member, token } = ok(await createRoom(running));
  return Object.assign(running, { owner: { id: member.id, token } });
}

export const createRoom = (
  running: Running,
  options: Partial<RequestOf<'POST /v1/room'>> = {},
  headers: HeaderValues = {},
) =>
  call(running, 'POST /v1/room', {
    body: {
      setupCode: running.server.setupCode ?? secret('setup'),
      ownerName: 'sam',
      settings: SETTINGS,
      ...options,
    },
    headers,
  });

export const join_ = (room: Running, inviteCode: string, headers: HeaderValues = {}) =>
  call(room, 'POST /v1/join', { body: { inviteCode }, headers });

/** Adds a member. Returns their id and invite code. */
export async function invited(room: Room, name: string, role: Role = 'contributor') {
  const body = { name, role };
  const answer = ok(await call(room, 'POST /v1/members', { token: room.owner.token, body }));
  return { id: answer.member.id, code: answer.invite.code };
}

export async function joined(room: Room, name: string, role?: Role): Promise<Person> {
  const { id, code } = await invited(room, name, role);
  return { id, token: ok(await join_(room, code)).token };
}

/** One more invite for a member. */
export const invite = async (room: Room, id: Id): Promise<string> =>
  ok(await call(room, 'POST /v1/members/{id}/invites', { token: room.owner.token, id, body: {} }))
    .code;

export const revoke = (room: Room, id: Id, token = room.owner.token) =>
  call(room, 'POST /v1/members/{id}/revoke', { token, id, body: {} });

/** Passes every check for a member's token, and changes nothing. */
export const probe = (room: Running, token: string, headers: HeaderValues = {}) =>
  call(room, 'GET /v1/goal', { token, headers });

/** The token works, as far as an endpoint of a later task can show it. */
export const works = async (room: Running, token: string) =>
  refused(await probe(room, token), notYet, 'the token works');

/** The whole log, which has to be an unbroken chain. */
export function events(room: Running): RoomEvent[] {
  const all = allEvents(room.store());
  assert.equal(verifyChain(all, null).ok, true);
  return all;
}

/** Waits for something that the server does right after it has answered. */
export async function until(holds: () => boolean, hint: string): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    if (holds()) return;
    await new Promise((done) => setTimeout(done, 5));
  }
  assert.fail(`never happened: ${hint}`);
}
