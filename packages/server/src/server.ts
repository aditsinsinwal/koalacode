/**
 * KC-111. Starts and stops the room server (D-111).
 *
 * Reads and writes: the store's file, the socket it listens on, and the clocks it is given.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import type { Endpoint } from '@koalacode/core';

import { SetupCode } from './access.ts';
import { expectedNames, isEveryAddress, isLoopback } from './address.ts';
import { Checks } from './checks.ts';
import { findTarget, sendRefusal, sendResult } from './http.ts';
import { Refusal } from './refusal.ts';
import { routesWith } from './routes/index.ts';
import { type OpenFailure, openStore, type Store } from './store/store.ts';

export interface StartOptions {
  /** The room's store. It is made if there is none. */
  file: string;
  /** The default is 127.0.0.1. */
  host?: string;
  /** The default is 0: the system chooses one. */
  port?: number;
  /** Says that the network is private and encrypted. Needed for a host that isn't loopback. */
  privateNetwork?: boolean;
  /** More names for the `Host` header. Needed for a host such as 0.0.0.0. */
  allowedHosts?: string[];
  clock?: () => Date;
  /** Milliseconds that never go back. */
  ticks?: () => number;
  log?: (entry: LogEntry) => void;
}

export interface LogEntry {
  method: string;
  /** `null` when the contract has no such endpoint. */
  endpoint: Endpoint | null;
  status: number;
  durationMs: number;
}

export interface RunningServer {
  url: string;
  /** Makes the room. `null` once there is one. */
  readonly setupCode: string | null;
  /** Finishes the requests in progress, then closes the store. Safe to call twice. */
  close(): Promise<void>;
}

export interface StartFailure {
  ok: false;
  /**
   * - `notPrivate`: the host isn't loopback, and nobody said that the network is private.
   * - `noAllowedHosts`: the host stands for every address, so the names to expect are missing.
   */
  code: OpenFailure['code'] | 'notPrivate' | 'noAllowedHosts' | 'portInUse' | 'cannotListen';
}

export async function startServer(
  options: StartOptions,
): Promise<{ ok: true; value: RunningServer } | StartFailure> {
  const { file, host = '127.0.0.1', port = 0, privateNetwork = false, allowedHosts = [] } = options;
  const { clock = () => new Date(), ticks = () => performance.now(), log = () => {} } = options;
  if (!isLoopback(host) && !privateNetwork) return { ok: false, code: 'notPrivate' };
  if (isEveryAddress(host) && allowedHosts.length === 0) {
    return { ok: false, code: 'noAllowedHosts' };
  }
  const opened = openStore({ file, clock });
  if (!opened.ok) return opened;
  const store = opened.value;

  const setup = new SetupCode();
  const names = expectedNames(host, allowedHosts);
  const checks = new Checks({ store, routes: routesWith(setup), names, ticks });
  const server = createServer({
    // The checks refuse a missing Host in our own form.
    requireHostHeader: false,
    headersTimeout: 10_000,
    requestTimeout: 30_000,
    connectionsCheckingInterval: 1_000,
  });
  server.maxConnections = 200;
  const stop = stopper(server);
  server.on('request', async (request, response) => {
    const start = ticks();
    const { method = '' } = request;
    const endpoint = await respond(checks, store, request, response);
    // Drops what is left of a body that was refused, so that the client can read its answer and go on.
    request.resume();
    // The client went away in the middle of its request, so nobody got an answer.
    if (request.errored !== null) return;
    try {
      log({ method, endpoint, status: response.statusCode, durationMs: ticks() - start });
    } catch {
      // A log that can't be written doesn't stop the room.
    }
  });

  const problem = roomProblem(store, setup) ?? (await listen(server, port, host));
  if (problem !== null) {
    store.close();
    return { ok: false, code: problem };
  }
  const address = server.address();
  const usedPort = typeof address === 'object' ? address?.port : undefined;
  let closed: Promise<void> | undefined;
  return {
    ok: true,
    value: {
      url: `http://${host.includes(':') ? `[${host}]` : host}:${usedPort}`,
      get setupCode() {
        return setup.code;
      },
      close: () => {
        closed ??= stop().then(() => store.close());
        return closed;
      },
    },
  };
}

/** Spends the setup code if there is a room already. */
function roomProblem(store: Store, setup: SetupCode): StartFailure['code'] | null {
  try {
    if (store.read((tx) => tx.room()) !== null) setup.spend();
    return null;
  } catch {
    return 'storeUnavailable';
  }
}

/** Always answers, and never says why something failed here. */
async function respond(
  checks: Checks,
  store: Store,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<Endpoint | null> {
  let endpoint: Endpoint | null = null;
  try {
    const target = findTarget(request);
    endpoint = target.endpoint;
    sendResult(response, await checks.answer(request, target));
  } catch (error) {
    sendRefusal(response, error instanceof Refusal ? error : serverError(store));
  }
  return endpoint;
}

function serverError(store: Store): Refusal {
  let failMode = null;
  try {
    failMode = store.read((tx) => tx.room())?.settings.failMode ?? null;
  } catch {
    // The room can't be read either.
  }
  return new Refusal({ code: 'roomUnreachable', params: { reason: 'server-error', failMode } });
}

function listen(
  server: Server,
  port: number,
  host: string,
): Promise<'portInUse' | 'cannotListen' | null> {
  return new Promise((done) => {
    // It stays, because an error later on, such as too many open files, must not end the process.
    server.on('error', (error: NodeJS.ErrnoException) =>
      done(error.code === 'EADDRINUSE' ? 'portInUse' : 'cannotListen'),
    );
    try {
      server.listen(port, host, () => done(null));
    } catch {
      done('cannotListen');
    }
  });
}

/** Makes the function that stops the server: no new connections, and each one ends with its answer. */
function stopper(server: Server): () => Promise<void> {
  const running = new Set<ServerResponse>();
  let stopping = false;
  const endIdle = () => {
    if (stopping && running.size === 0) server.closeAllConnections();
  };
  server.on('request', (_request, response) => {
    running.add(response);
    if (stopping) response.shouldKeepAlive = false;
    response.on('close', () => {
      running.delete(response);
      endIdle();
    });
  });
  return () =>
    new Promise((done) => {
      stopping = true;
      for (const response of running) response.shouldKeepAlive = false;
      server.close(() => done());
      endIdle();
    });
}
