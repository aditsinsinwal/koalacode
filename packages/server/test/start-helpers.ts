/**
 * KC-128. Shared by the tests that start the server: a second network address that needs no network,
 * certificates that only these tests trust, and requests that stay unfinished.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { request } from 'node:https';
import { connect, createServer, Server, type Socket } from 'node:net';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { Answer, Running } from './http-helpers.ts';

/** Milliseconds for something that takes far less, also on a busy machine. */
export const LIMIT = 20_000;

/** Addresses of a private network. No test listens on them: `fakeNetwork` takes their place. */
export const PRIVATE = '10.99.0.7';
/** In 100.64.0.0/10, which Tailscale uses. */
export const TAILNET = '100.64.0.7';
/** One that this computer does not have. */
export const ABSENT = '10.99.0.8';

/** Where requests to PRIVATE and TAILNET come from. */
const ELSEWHERE = '10.99.0.20';

/** An address and port that something was asked to listen on. */
export interface Door {
  host: string;
  /** The port that was asked for. */
  asked: number;
  /** The port that it says it has. */
  port: number;
  server: Server;
  /** The port on 127.0.0.1 where it can be reached. */
  reach: () => number;
}

const portOf = (server: Server, address = server.address): number => {
  const own = Reflect.apply(address, server, []);
  return typeof own === 'object' && own !== null ? own.port : 0;
};

/** A server that does nothing, on a free port of 127.0.0.1. */
async function dummy(): Promise<Server> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

export async function freePort(): Promise<number> {
  const server = await dummy();
  const port = portOf(server);
  server.close();
  await once(server, 'close');
  return port;
}

/** A port on which another program listens until the test is over. */
export async function takenPort(t: TestContext): Promise<number> {
  const server = await dummy();
  t.after(() => server.close());
  return portOf(server);
}

function comesFromElsewhere(server: Server): void {
  const { emit } = server;
  server.emit = (name: string | symbol, ...args: unknown[]) => {
    if (name === 'request') {
      const { socket } = args[0] as IncomingMessage;
      Object.defineProperty(socket, 'remoteAddress', { value: ELSEWHERE, configurable: true });
    }
    return Reflect.apply(emit, server, [name, ...args]) as boolean;
  };
}

/**
 * From now on, servers that listen on PRIVATE or TAILNET listen on some port of 127.0.0.1, but say
 * that they have the address and port they were asked for, and that their requests come from another
 * computer. ABSENT fails as on a real computer.
 * `ports` replaces ports of 127.0.0.1 in the same way. Returns every door, in the order asked for, and
 * closes them after the test.
 */
export async function fakeNetwork(
  t: TestContext,
  ports: Readonly<Record<number, number>> = {},
): Promise<Door[]> {
  const doors: Door[] = [];
  // What a broken server leaves open would keep the process alive.
  t.after(() => {
    for (const { server } of doors) server.close();
  });
  const spare = await freePort();
  const { listen, address } = Server.prototype;
  t.mock.method(Server.prototype, 'listen', function (this: Server, ...args: unknown[]) {
    const [first, second] = args;
    const given = (typeof first === 'object' ? first : { port: first, host: second }) as {
      port?: number;
      host?: string;
    };
    const { host = '' } = given;
    const asked = Number(given.port ?? 0);
    const isFake = [PRIVATE, TAILNET, ABSENT].includes(host);
    const instead = isFake ? 0 : ports[asked];
    const door: Door = {
      host,
      asked,
      get port() {
        if (instead === undefined) return portOf(this.server, address);
        return asked === 0 ? spare : asked;
      },
      server: this,
      reach: () => portOf(this, address),
    };
    doors.push(door);
    if (host === ABSENT) {
      const code = 'EADDRNOTAVAIL';
      const error = Object.assign(new Error(`listen ${code}: ${host}`), { code });
      process.nextTick(() => this.emit('error', error));
      return this;
    }
    if (instead === undefined) return Reflect.apply(listen, this, args);
    this.address = () => ({ address: host, family: 'IPv4', port: door.port });
    if (isFake) comesFromElsewhere(this);
    const callback = args.find((arg) => typeof arg === 'function');
    return Reflect.apply(listen, this, [instead, '127.0.0.1', callback]);
  });
  return doors;
}

/** What `call` and `raw` need to reach a port of 127.0.0.1. */
export const reachedAt = (port: number): Pick<Running, 'server' | 'port' | 'answers'> => ({
  server: {
    url: `http://127.0.0.1:${port}`,
    privateUrl: null,
    setupCode: null,
    close: async () => {},
  },
  port,
  answers: [],
});

/** A certificate and its key, in files and as text. */
export interface Certificate {
  certFile: string;
  keyFile: string;
  cert: string;
  key: string;
}

/** Makes a certificate for these names that is valid for a day. The key is never in the repository. */
export function certificate(folder: string, id: string, names: string[]): Certificate {
  const [certFile, keyFile] = [join(folder, `${id}.crt`), join(folder, `${id}.key`)];
  const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1'];
  args.push('-subj', `/CN=${names[0]}`, '-keyout', keyFile, '-out', certFile);
  args.push('-addext', `subjectAltName=${names.map((name) => `DNS:${name}`).join()}`);
  const { status, stderr, error } = spawnSync('openssl', args, { encoding: 'utf8' });
  assert.equal(status, 0, `openssl made no certificate: ${error ?? stderr}`);
  const [cert, key] = [readFileSync(certFile, 'utf8'), readFileSync(keyFile, 'utf8')];
  return { certFile, keyFile, cert, key };
}

export interface SecureOptions {
  /** The name that the certificate has to have. */
  name: string;
  /** The certificate to trust. */
  ca: string;
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string;
  /** The last byte of the body waits for this. */
  hold?: Promise<void>;
}

/** One request with HTTPS, as another computer would send it to `name`. */
export async function secure(door: Door, options: SecureOptions): Promise<Answer> {
  const { name, ca, method = 'GET', path = '/v1/health', headers = {}, body, hold } = options;
  const sent = request({
    host: '127.0.0.1',
    port: door.reach(),
    servername: name,
    ca,
    agent: false,
    method,
    path,
    timeout: LIMIT,
    headers: {
      Host: `${name}:${door.port}`,
      'Koala-Version': '1.0',
      'Koala-Client': 'cli',
      ...(body === undefined
        ? {}
        : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
      ...headers,
    },
  });
  sent.on('timeout', () => sent.destroy(new Error(`${LIMIT} ms`)));
  const answered = once(sent, 'response');
  if (hold !== undefined && body !== undefined) {
    sent.write(body.slice(0, -1));
    hold.then(() => sent.end(body.slice(-1)));
  } else sent.end(body);
  try {
    const [response] = (await answered) as [IncomingMessage];
    let text = '';
    for await (const part of response.setEncoding('utf8')) text += part;
    return { status: response.statusCode ?? 0, headers: {}, text, body: JSON.parse(text) };
  } catch (error) {
    return assert.fail(`HTTPS ${method} ${path} at ${name}: no answer: ${error}`);
  }
}

/** The start of a request that never ends. Ends its connection after the test. */
export async function unfinished(t: TestContext, port: number): Promise<Socket> {
  const socket = connect(port, '127.0.0.1');
  t.after(() => socket.destroy());
  socket.on('error', () => {});
  await once(socket, 'connect');
  const lines = ['POST /v1/room HTTP/1.1', `Host: 127.0.0.1:${port}`, 'Koala-Version: 1.0'];
  lines.push('Content-Type: application/json', 'Content-Length: 9', '', '{');
  socket.write(lines.join('\r\n'));
  return socket;
}

/** Something that a test lets go when it wants to. */
export function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>((done) => {
    open = done;
  });
  return { opened, open: () => open() };
}

/** The code of the error, or `null` when somebody listens. */
export const refusedAt = (port: number): Promise<string | null> =>
  new Promise((done) => {
    const socket = connect(port, '127.0.0.1');
    socket.on('connect', () => {
      socket.destroy();
      done(null);
    });
    socket.on('error', (error: NodeJS.ErrnoException) => done(error.code ?? ''));
  });
