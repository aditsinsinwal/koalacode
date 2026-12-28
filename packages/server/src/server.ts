/**
 * KC-111. KC-120. KC-121. KC-128. KC-130. KC-152. Starts and stops the room server (D-111, D-118, D-121, D-132).
 *
 * Reads and writes: the store's file, the sockets it listens on, and the clocks it is given.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import type { Socket } from 'node:net';

import type { Endpoint } from '@koalacode/core';

import { SetupCode } from './access.ts';
import { addressKey, expectedNames, isEveryAddress, isLoopback, urlHost } from './address.ts';
import { Checks } from './checks.ts';
import { Dashboard, isDashboard } from './dashboard/dashboard.ts';
import { Sessions } from './dashboard/sessions.ts';
import { findTarget, sendRefusal, sendResult } from './http.ts';
import { startPruning } from './prune.ts';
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
  /**
   * A certificate and its key, as PEM text. With it, `host` speaks HTTPS, and 127.0.0.1 speaks plain
   * HTTP on the same port.
   */
  tls?: { cert: string; key: string };
  /** Says that the network is private and encrypted. A host that isn't loopback needs this or `tls`. */
  privateNetwork?: boolean;
  /** More names for the `Host` header. Needed with `tls`, and for a host such as 0.0.0.0. */
  allowedHosts?: string[];
  clock?: () => Date;
  /** Milliseconds that never go back. */
  ticks?: () => number;
  log?: (entry: LogEntry) => void;
  /** Milliseconds between two looks at whether old data is due. The default is 10 minutes. */
  pruneEveryMs?: number;
  /** Old data could not be deleted. The server goes on and tries again at the next look. */
  onPruneFailure?: () => void;
}

export interface LogEntry {
  method: string;
  /** `null` when the contract has no such endpoint, as for a page of the dashboard. */
  endpoint: Endpoint | null;
  status: number;
  durationMs: number;
}

export interface RunningServer {
  /** With `tls`, the address for this computer. */
  url: string;
  /** With `tls`, the address for other computers. Otherwise `null`. */
  privateUrl: string | null;
  /** Makes the room. `null` once there is one. */
  readonly setupCode: string | null;
  /** Finishes the requests in progress, then closes the store. Safe to call twice. */
  close(): Promise<void>;
}

export interface StartFailure {
  ok: false;
  /**
   * - `notPrivate`: the host isn't loopback, without `tls` or the word that the network is private.
   * - `noAllowedHosts`: the names to expect are missing, with `tls` or a host for every address.
   * - `badCertificate`: the certificate and key can't be used.
   */
  code:
    | OpenFailure['code']
    | 'notPrivate'
    | 'noAllowedHosts'
    | 'badCertificate'
    | 'portInUse'
    | 'cannotListen';
}

export async function startServer(
  options: StartOptions,
): Promise<{ ok: true; value: RunningServer } | StartFailure> {
  const { file, host = '127.0.0.1', port = 0, tls, privateNetwork = false } = options;
  const { allowedHosts = [], log = () => {} } = options;
  const { clock = () => new Date(), ticks = () => performance.now() } = options;
  if (!isLoopback(host) && !privateNetwork && tls === undefined) {
    return { ok: false, code: 'notPrivate' };
  }
  const [mainName] = allowedHosts;
  if ((isEveryAddress(host) || tls !== undefined) && mainName === undefined) {
    return { ok: false, code: 'noAllowedHosts' };
  }
  const listeners = makeListeners(host, tls);
  if (listeners === null) return { ok: false, code: 'badCertificate' };
  const opened = openStore({ file, clock });
  if (!opened.ok) return opened;
  const store = opened.value;

  const setup = new SetupCode();
  const names = expectedNames(host, allowedHosts);
  const sessions = new Sessions();
  /** So that what was deleted is not left there. When it fails, the next prune does it (D-130). */
  const emptyLog = () => {
    try {
      store.emptyLog();
    } catch {
      // The change is stored, so the answer has to say so.
    }
  };
  const checks = new Checks({ store, routes: routesWith(setup, sessions, emptyLog), names, ticks });
  const dashboard = new Dashboard(checks, sessions);
  const onRequest = async (request: IncomingMessage, response: ServerResponse) => {
    const start = ticks();
    const { method = '' } = request;
    const endpoint = isDashboard(request)
      ? await showPage(dashboard, store, request, response)
      : await respond(checks, store, request, response);
    // Drops what is left of a body that was refused, so that the client can read its answer and go on.
    request.resume();
    // The client went away in the middle of its request, so nobody got an answer.
    if (request.errored !== null) return;
    try {
      log({ method, endpoint, status: response.statusCode, durationMs: ticks() - start });
    } catch {
      // A log that can't be written doesn't stop the room.
    }
  };
  const stops = listeners.map(({ server }) => {
    server.maxConnections = MAX_CONNECTIONS;
    limitEachAddress(server);
    const stop = stopper(server);
    server.on('request', onRequest);
    return stop;
  });
  const closeAll = async () => {
    await Promise.all(stops.map((stop) => stop()));
    store.close();
  };

  const used = roomProblem(store, setup) ?? (await listenAll(listeners, port));
  if (typeof used === 'string') {
    await closeAll();
    return { ok: false, code: used };
  }
  const own = tls === undefined ? host : '127.0.0.1';
  const { pruneEveryMs: everyMs, onPruneFailure: onFailure } = options;
  const pruning = startPruning({
    ...{ store, clock },
    ...(everyMs === undefined ? {} : { everyMs }),
    ...(onFailure === undefined ? {} : { onFailure }),
  });
  let closed: Promise<void> | undefined;
  return {
    ok: true,
    value: {
      url: `http://${own.includes(':') ? `[${own}]` : own}:${used}`,
      privateUrl:
        tls === undefined || mainName === undefined
          ? null
          : `https://${urlHost(mainName) ?? mainName}:${used}`,
      get setupCode() {
        return setup.code;
      },
      close: () => {
        pruning.stop();
        closed ??= closeAll();
        return closed;
      },
    },
  };
}

const MAX_CONNECTIONS = 200;
/** More than the 100 requests a token may send at once, and never enough to keep everybody else out. */
const MAX_CONNECTIONS_EACH = 150;

/** Closes a new connection from an address that has its share already, before anything is read. */
function limitEachAddress(server: Server): void {
  const open = new Map<string, number>();
  server.on('connection', (socket: Socket) => {
    const key = addressKey(socket.remoteAddress ?? '');
    const count = (open.get(key) ?? 0) + 1;
    open.set(key, count);
    socket.on('close', () => {
      const left = (open.get(key) ?? 0) - 1;
      if (left > 0) open.set(key, left);
      else open.delete(key);
    });
    if (count > MAX_CONNECTIONS_EACH) socket.destroy();
  });
}

interface Listener {
  host: string;
  server: Server;
}

/** `null` when the certificate and key can't be used. */
function makeListeners(host: string, tls: StartOptions['tls']): Listener[] | null {
  const limits = {
    // The checks refuse a missing Host in our own form.
    requireHostHeader: false,
    headersTimeout: 10_000,
    requestTimeout: 30_000,
    connectionsCheckingInterval: 1_000,
  };
  if (tls === undefined) return [{ host, server: createServer(limits) }];
  const { cert, key } = tls;
  try {
    const secure = createSecureServer({
      ...limits,
      handshakeTimeout: 10_000,
      minVersion: 'TLSv1.2',
      ...{ cert, key },
    });
    const here = { host: '127.0.0.1', server: createServer(limits) };
    return [here, { host, server: secure }];
  } catch {
    return null;
  }
}

/** Listens on one port at every address. Returns the port, or what went wrong. */
async function listenAll(
  listeners: Listener[],
  port: number,
): Promise<number | 'portInUse' | 'cannotListen'> {
  let used = port;
  for (const { server, host } of listeners) {
    const problem = await listen(server, used, host);
    if (problem !== null) return problem;
    const address = server.address();
    if (typeof address === 'object' && address !== null) used = address.port;
  }
  return used;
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

/** The same for the dashboard. The log names no endpoint for a page. */
async function showPage(
  dashboard: Dashboard,
  store: Store,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<null> {
  try {
    await dashboard.answer(request, response);
  } catch (error) {
    dashboard.refuse(response, error instanceof Refusal ? error : serverError(store));
  }
  return null;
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
  // `closeAllConnections` leaves out those that haven't agreed on a key for HTTPS yet.
  const sockets = new Set<Socket>();
  let stopping = false;
  const endIdle = () => {
    if (!stopping || running.size > 0) return;
    server.closeAllConnections();
    for (const socket of sockets) socket.destroy();
  };
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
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
