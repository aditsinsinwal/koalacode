/**
 * KC-210, KC-224, KC-265, issue #81, issue #85. The typed client for server API v1, shared by the CLI,
 * the MCP server and the hooks.
 *
 * Purity: I/O. Sends HTTP requests to the given room server and to nothing else.
 * Reads: only its arguments. No files, no environment.
 *
 * It never throws, and no error it builds contains the token or the underlying exception.
 */
import {
  type Api,
  describeFailure,
  ENDPOINTS,
  type Endpoint,
  type ErrorCode,
  type EventClient,
  type Failure,
  type Id,
  parseId,
  type QueryOf,
  type RequestOf,
  type ResponseOf,
} from '@koalacode/core';
import { AnswerTooLarge, createSend, type Send } from './http.ts';

export { ANSWER_BYTES, AnswerTooLarge, createSend, type Send } from './http.ts';

export interface ClientError {
  unreadableAnswer?: true;
  /** A newer server may send a code we do not know. It is still a denial. */
  code: ErrorCode | (string & {});
  params: object;
  message: string;
  next: string;
}

export type ClientResult<T> = { ok: true; value: T } | { ok: false; error: ClientError };

export interface ClientOptions {
  serverUrl: string;
  token: string;
  client: EventClient;
  /** Set when an agent is acting. Without it the room takes the caller to be the person. */
  sessionId?: Id | undefined;
  subagentId?: Id | undefined;
  correlationId?: Id | undefined;
  model?: string | undefined;
  timeoutMs?: number | undefined;
  /** How requests are sent: `createSend` unless told otherwise. Tests may pass `fetch`. */
  fetch?: Send | undefined;
  /** Allows plain http to another machine, for an encrypting private network (brief §9). */
  allowPlainHttp?: boolean | undefined;
}

export type CallArgs<E extends Endpoint> = (E extends `${string}{id}${string}`
  ? { id: Id }
  : unknown) &
  (QueryOf<E> extends null ? unknown : { query?: QueryOf<E> }) &
  (RequestOf<E> extends null ? unknown : { body: RequestOf<E> });

/** Endpoints with no id and no body can be called with the name alone. */
type Rest<E extends Endpoint> =
  Record<never, never> extends CallArgs<E> ? [args?: CallArgs<E>] : [args: CallArgs<E>];

export interface Client {
  call<E extends keyof Api>(endpoint: E, ...args: Rest<E>): Promise<ClientResult<ResponseOf<E>>>;
}

/**
 * The shape of an id, for JSON schemas and quick checks. A request checks each id with core's
 * `parseId`, which also refuses one that redaction would change (issue #81).
 */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const DEFAULT_TIMEOUT_MS = 800;
const CONTRACT = '1.0';
/**
 * Each request sends the oldest contract version that has what it uses (api-v1, "Versions"), so
 * one that needs a newer room fails alone, and every other request keeps working with an older one.
 */
const NEEDS: Partial<Readonly<Record<Endpoint, string>>> = { 'POST /v1/dashboard/links': '1.3' };
/**
 * Not `fetch`: with `NODE_USE_ENV_PROXY` it sends through a proxy named in the environment, which
 * over plain http would see the token (issue #85).
 */
const SEND = createSend();

export function clientFailure(failure: Failure): { ok: false; error: ClientError } {
  return { ok: false, error: { ...failure, ...describeFailure(failure) } };
}

const unreachable = (reason: 'no-connection' | 'timeout' | 'server-error') =>
  clientFailure({ code: 'roomUnreachable', params: { reason, failMode: null } });

const badInput = (field: string, problem: 'bad-format' | 'not-allowed') =>
  clientFailure({ code: 'invalidInput', params: { field, problem } });

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function serverBase(options: ClientOptions): string | undefined {
  let url: URL;
  try {
    url = new URL(options.serverUrl);
  } catch {
    return undefined;
  }
  const loopback = /^(localhost|\[::1\]|127\.\d+\.\d+\.\d+)$/.test(url.hostname);
  const safe =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && (loopback || options.allowPlainHttp === true));
  if (!safe || url.username !== '' || url.password !== '') return undefined;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** Parses JSON, removing the token from every string in case the server echoed it. */
function parse(text: string, token: string): unknown {
  const redact = (value: string) => (token === '' ? value : value.replaceAll(token, '[redacted]'));
  return JSON.parse(redact(text), (_key, value) =>
    typeof value === 'string' ? redact(value) : value,
  );
}

function denial(body: unknown): { ok: false; error: ClientError } | undefined {
  const error = isObject(body) ? body['error'] : undefined;
  if (!isObject(error) || typeof error['code'] !== 'string') return undefined;
  const { code, params, message, next } = error;
  return {
    ok: false,
    error: {
      code,
      params: isObject(params) ? params : {},
      message: typeof message === 'string' ? message : 'The room refused this.',
      next: typeof next === 'string' ? next : 'Run `koala doctor` to find the problem.',
    },
  };
}

export function createClient(options: ClientOptions): Client {
  const send: Send = options.fetch ?? SEND;

  async function call(
    endpoint: Endpoint,
    args: { id?: string; query?: object | null; body?: unknown } = {},
  ): Promise<ClientResult<unknown>> {
    const base = serverBase(options);
    if (base === undefined) return badInput('serverUrl', 'not-allowed');

    const [method = '', template = ''] = endpoint.split(' ');
    let path = template;
    if (template.includes('{id}')) {
      if (!parseId('id', args.id).ok) return badInput('id', 'bad-format');
      path = template.replace('{id}', args.id ?? '');
    }
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(args.query ?? {})) {
      if (value !== undefined) query.set(key, String(value));
    }
    if (query.size > 0) path += `?${query}`;

    const headers: Record<string, string> = {
      'Koala-Version': NEEDS[endpoint] ?? CONTRACT,
      'Koala-Client': options.client,
    };
    for (const [name, value] of [
      ['Koala-Session', options.sessionId],
      ['Koala-Subagent', options.subagentId],
      ['Koala-Correlation', options.correlationId],
    ] as const) {
      if (value === undefined) continue;
      if (!parseId(name, value).ok) return badInput(name, 'bad-format');
      headers[name] = value;
    }
    // A model name a header cannot carry is left out, which the room records as `unknown`.
    if (options.model !== undefined && /^[\x20-\x7e]{1,120}$/.test(options.model)) {
      headers['Koala-Model'] = options.model;
    }
    if (ENDPOINTS[endpoint].roles !== null) headers['Authorization'] = `Bearer ${options.token}`;
    const hasBody = args.body !== undefined && args.body !== null;
    if (hasBody) headers['Content-Type'] = 'application/json';

    const signal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    let status: number;
    let text: string;
    try {
      const response = await send(`${base}${path}`, {
        method,
        headers,
        signal,
        // A redirect could carry the token somewhere else.
        redirect: 'error',
        ...(hasBody ? { body: JSON.stringify(args.body) } : {}),
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      if (signal.aborted) return unreachable('timeout');
      return unreachable(error instanceof AnswerTooLarge ? 'server-error' : 'no-connection');
    }

    let body: unknown;
    try {
      body = parse(text, options.token);
    } catch {
      body = undefined;
    }
    if (status !== 200) return denial(body) ?? unreachable('server-error');
    if (isObject(body)) return { ok: true, value: body };
    const failure = unreachable('server-error');
    failure.error.unreadableAnswer = true;
    return failure;
  }

  return { call: call as Client['call'] };
}
