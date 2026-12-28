/**
 * KC-111. KC-112. KC-114. KC-128. KC-130. Every check on a request, in the order of D-111, and then its handler.
 *
 * Reads and writes: the request, the store, and the counts of requests.
 */
import type { IncomingMessage } from 'node:http';

import {
  API_VERSION,
  checkEndpoint,
  ENDPOINTS,
  type Endpoint,
  type Failure,
  HEADERS,
  type Member,
  parseHeaders,
  parseId,
  parseQuery,
  parseRequest,
  type RequestContext,
  type RequestOf,
  type ResponseOf,
  type Timestamp,
} from '@koalacode/core';

import { bearerHash, identify } from './access.ts';
import { addressKey, isExpected, isLoopback } from './address.ts';
import { endExpired } from './expiry.ts';
import { readJson, type Target } from './http.ts';
import { Limits } from './limits.ts';
import { need, Refusal, refuse, refuseInput } from './refusal.ts';
import type { Call, Route, Routes } from './routes/route.ts';
import { actorOf } from './rules.ts';
import type { ReadTx, Store } from './store/store.ts';

type Unresolved = (failure: Failure<'principalUnresolved'>) => object;
type Headers = Readonly<Record<string, string | undefined>>;

/** A request that is ready for the checks inside the transaction. */
interface Asked {
  target: Target;
  body: unknown;
  /** The hash of the token that was sent, or `null` when there was none. */
  tokenHash: string | null;
  /** `null` only for health. */
  context: ReturnType<typeof parseHeaders> | null;
  address: string;
}

/** A page is only ever asked for by a person. */
const DASHBOARD: RequestContext = {
  version: API_VERSION,
  client: 'dashboard',
  sessionId: null,
  subagentId: null,
  correlationId: 'unknown',
  causationId: null,
  model: 'unknown',
};

export class Checks {
  readonly #store: Store;
  readonly #routes: Routes;
  readonly #names: ReadonlySet<string>;
  readonly #ticks: () => number;
  readonly #byToken = new Limits({ burst: 100, every: 50, most: 5_000 });
  readonly #byAddress = new Limits({ burst: 20, every: 3_000, most: 5_000 });

  constructor(options: {
    store: Store;
    routes: Routes;
    /** What the `Host` header may name. */
    names: ReadonlySet<string>;
    ticks: () => number;
  }) {
    this.#store = options.store;
    this.#routes = options.routes;
    this.#names = options.names;
    this.#ticks = options.ticks;
  }

  /** The result of the endpoint. Throws a `Refusal`, or any other error when something fails here. */
  async answer(request: IncomingMessage, target: Target): Promise<object> {
    const { endpoint } = target;
    // Once the client has gone, the socket no longer knows it.
    const address = request.socket.remoteAddress ?? '';
    // Node joins repeated headers, except `set-cookie`, which nothing here reads.
    const sent = request.headers as Headers;
    const route = this.#routes[endpoint];
    const ignoreSession = route !== undefined && 'write' in route && route.ignoreSession === true;
    const headers = ignoreSession ? withoutSession(sent) : sent;
    const isHealth = endpoint === 'GET /v1/health';
    const context = isHealth ? null : parseHeaders(headers);

    if (this.schemeOf(request) === null) refuseInput(null, 'not-allowed');
    if (context?.ok === false && context.code === 'versionMismatch') refuse(context);
    const body = await readJson(request);
    const isOpen = ENDPOINTS[endpoint].roles === null;
    if (isOpen && !isHealth) this.#count(this.#byAddress, addressKey(address));

    const tokenHash = bearerHash(headers['authorization']);
    return this.#handle({ target, body, tokenHash, context, address });
  }

  /** The scheme of a request, or `null` when it is for another name or from a page elsewhere. */
  schemeOf(request: IncomingMessage): 'http' | 'https' | null {
    const headers = request.headers as Headers;
    // Only a socket with TLS has this property.
    const scheme = 'encrypted' in request.socket ? 'https' : 'http';
    return isExpected(this.#names, headers, scheme) ? scheme : null;
  }

  /** What the endpoint answers the dashboard, for the member whose token has this hash. */
  ask<E extends Endpoint>(
    { address, tokenHash }: Pick<Asked, 'address' | 'tokenHash'>,
    endpoint: E,
    { id, query = '', body }: { id?: string; query?: string; body?: RequestOf<E> } = {},
  ): ResponseOf<E> {
    const target = { endpoint, id, query };
    const context = { ok: true, value: DASHBOARD } as const;
    return this.#handle({ target, body, tokenHash, context, address }) as ResponseOf<E>;
  }

  /** Counts a try at signing in for its address, like a try at an invite code. */
  countSignIn(address: string): void {
    this.#count(this.#byAddress, addressKey(address));
  }

  /** Whether the token with this hash still works. This doesn't count. */
  isUsable(tokenHash: string): boolean {
    try {
      this.#store.read((tx) => identify(tx, tokenHash));
      return true;
    } catch (error) {
      if (error instanceof Refusal) return false;
      throw error;
    }
  }

  /** The time as the store has it, which never goes back. */
  now(): Timestamp {
    return this.#store.read((tx) => tx.now);
  }

  #handle({ target, body, tokenHash, context, address }: Asked): object {
    const { endpoint } = target;
    const route = this.#routes[endpoint] as Route<Endpoint> | undefined;
    const allowEnded = route !== undefined && 'write' in route && route.allowEnded === true;
    const isOpen = ENDPOINTS[endpoint].roles === null;

    return this.#run(route, (tx) => {
      const member = isOpen ? null : this.#identify(tx, tokenHash, address);
      const known = context === null ? null : need(context);
      const actor =
        member && known && actorOf(tx, { ...known, memberId: member.id }, { allowEnded });
      if (member && actor) need(checkEndpoint(endpoint, member.role, actor.principal));
      return {
        id: target.id === undefined ? null : need(parseId('id', target.id)),
        query: need(parseQuery(endpoint, new URLSearchParams(target.query))),
        body: need(parseRequest(endpoint, body)),
        actor,
        member,
        tokenHash: isOpen ? null : tokenHash,
        context: known,
        isLocal: isLoopback(address),
      };
    });
  }

  /** Checks and handles in one transaction, so nothing can change in between. */
  #run(route: Route<Endpoint> | undefined, check: (tx: ReadTx) => object): object {
    // `check` makes the call that this endpoint's handler takes. The types can't follow that.
    const callFor = check as (tx: ReadTx) => Call<Endpoint>;
    if (route !== undefined && 'write' in route) {
      const result = this.#store.write((tx) => {
        let call: Call<Endpoint>;
        try {
          call = callFor(tx);
        } catch (error) {
          return unresolvedAnswer(route, error);
        }
        endExpired(tx);
        return route.write(call, tx);
      });
      route.stored?.();
      return result;
    }
    return this.#store.read((tx) => {
      const call = callFor(tx);
      if (route === undefined) throw new Error('no handler yet');
      return route.read(call, tx);
    });
  }

  /** A valid token has a count of its own. Every other request counts for its address. */
  #identify(tx: ReadTx, tokenHash: string | null, address: string): Member {
    try {
      const member = identify(tx, tokenHash);
      if (tokenHash !== null) this.#count(this.#byToken, tokenHash);
      return member;
    } catch (error) {
      if (error instanceof Refusal && error.failure.code === 'tokenInvalid') {
        this.#count(this.#byAddress, addressKey(address));
      }
      throw error;
    }
  }

  #count(limits: Limits, key: string): void {
    const retryAfterSeconds = limits.take(key, this.#ticks());
    if (retryAfterSeconds > 0) refuse({ code: 'rateLimited', params: { retryAfterSeconds } });
  }
}

const withoutSession = (headers: Headers): Headers => ({
  ...headers,
  [HEADERS.session.toLowerCase()]: undefined,
  [HEADERS.subagent.toLowerCase()]: undefined,
});

/** The endpoint's own answer when nobody can be resolved. Every other error goes on. */
function unresolvedAnswer({ unresolved }: { unresolved?: Unresolved }, error: unknown): object {
  if (unresolved === undefined || !(error instanceof Refusal)) throw error;
  const { failure } = error;
  if (failure.code !== 'principalUnresolved') throw error;
  return unresolved(failure);
}
