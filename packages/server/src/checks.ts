/**
 * KC-111. KC-112. KC-128. Every check on a request, in the order of D-111, and then its handler.
 *
 * Reads and writes: the request, the store, and the counts of requests.
 */
import type { IncomingMessage } from 'node:http';

import {
  type Actor,
  checkEndpoint,
  ENDPOINTS,
  type Endpoint,
  type Failure,
  type Member,
  parseHeaders,
  parseId,
  parseQuery,
  parseRequest,
  type RequestContext,
  resolveActor,
} from '@koalacode/core';

import { identify } from './access.ts';
import { addressKey, isExpected, isLoopback } from './address.ts';
import { endExpired } from './expiry.ts';
import { readJson, type Target } from './http.ts';
import { Limits } from './limits.ts';
import { need, Refusal, refuse, refuseInput } from './refusal.ts';
import type { Call, Route, Routes } from './routes/route.ts';
import type { ReadTx, Store } from './store/store.ts';

type Unresolved = (failure: Failure<'principalUnresolved'>) => object;
type Headers = Readonly<Record<string, string | undefined>>;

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
    const headers = request.headers as Headers;
    const isHealth = endpoint === 'GET /v1/health';
    const context = isHealth ? null : parseHeaders(headers);

    // Only a socket with TLS has this property.
    const scheme = 'encrypted' in request.socket ? 'https' : 'http';
    if (!isExpected(this.#names, headers, scheme)) refuseInput(null, 'not-allowed');
    if (context?.ok === false && context.code === 'versionMismatch') refuse(context);
    const body = await readJson(request);
    const isOpen = ENDPOINTS[endpoint].roles === null;
    if (isOpen && !isHealth) this.#count(this.#byAddress, addressKey(address));

    const route = this.#routes[endpoint] as Route<Endpoint> | undefined;
    const allowEnded = route !== undefined && 'write' in route && route.allowEnded === true;
    return this.#run(route, (tx) => {
      const member = isOpen ? null : this.#identify(tx, headers['authorization'], address);
      const known = context === null ? null : need(context);
      const actor = member && known && actorFor(tx, member, known, { allowEnded });
      if (member && actor) need(checkEndpoint(endpoint, member.role, actor.principal));
      return {
        id: target.id === undefined ? null : need(parseId('id', target.id)),
        query: need(parseQuery(endpoint, new URLSearchParams(target.query))),
        body: need(parseRequest(endpoint, body)),
        actor,
        member,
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
  #identify(tx: ReadTx, authorization: string | undefined, address: string): Member {
    try {
      const { member, tokenHash } = identify(tx, authorization);
      this.#count(this.#byToken, tokenHash);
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

/** The endpoint's own answer when nobody can be resolved. Every other error goes on. */
function unresolvedAnswer({ unresolved }: { unresolved?: Unresolved }, error: unknown): object {
  if (unresolved === undefined || !(error instanceof Refusal)) throw error;
  const { failure } = error;
  if (failure.code !== 'principalUnresolved') throw error;
  return unresolved(failure);
}

const NOBODY = { sessions: new Map(), subagents: new Map() };

function actorFor(
  tx: ReadTx,
  member: Member,
  { sessionId, subagentId }: RequestContext,
  options: { allowEnded: boolean },
): Actor {
  const known =
    sessionId === null ? NOBODY : { sessions: tx.sessions(), subagents: tx.subagents() };
  return need(resolveActor({ memberId: member.id, sessionId, subagentId }, known, options));
}
