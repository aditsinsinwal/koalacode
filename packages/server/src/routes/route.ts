/**
 * KC-111. KC-130. Types only: what a handler gets and returns.
 *
 * Reads and writes: nothing.
 */
import type {
  Actor,
  Endpoint,
  Failure,
  Id,
  Member,
  QueryOf,
  RequestContext,
  RequestOf,
  ResponseOf,
} from '@koalacode/core';

import type { ReadTx, WriteTx } from '../store/store.ts';

/** The endpoints without a member token. */
type OpenEndpoint = 'GET /v1/health' | 'POST /v1/room' | 'POST /v1/join';

/** A request that has passed every check in `checks.ts`. */
export interface Call<E extends Endpoint> {
  id: E extends `${string}{id}${string}` ? Id : null;
  query: QueryOf<E>;
  body: RequestOf<E>;
  actor: E extends OpenEndpoint ? null : Actor;
  /** The person whose token it is. */
  member: E extends OpenEndpoint ? null : Member;
  /** The hash of that token. */
  tokenHash: E extends OpenEndpoint ? null : string;
  /** Health is answered whatever the headers say. */
  context: E extends 'GET /v1/health' ? null : RequestContext;
  /** Whether it was sent from this machine. */
  isLocal: boolean;
}

/** The clock is `tx.now`. A handler refuses by throwing, which undoes what it wrote. */
type Handler<E extends Endpoint, Tx> = (call: Call<E>, tx: Tx) => ResponseOf<E>;

export type Route<E extends Endpoint> =
  | { read: Handler<E, ReadTx> }
  | {
      write: Handler<E, WriteTx>;
      /** Runs once the change is stored. */
      stored?: () => void;
      /** Whether a session that has ended may still send this. */
      allowEnded?: boolean;
      /** Whether `Koala-Session` and `Koala-Subagent` are not looked at. The person is acting. */
      ignoreSession?: boolean;
      /** Answers a request whose actor can't be resolved. Without it, that is an error. */
      unresolved?: (failure: Failure<'principalUnresolved'>) => ResponseOf<E>;
    };

/** An endpoint that is missing here passes the checks and then answers `server-error`. */
export type Routes = { readonly [E in Endpoint]?: Route<E> };
