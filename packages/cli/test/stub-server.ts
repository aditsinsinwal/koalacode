/**
 * KC-210. A stub room server for tests: answers from the contract's examples, on loopback only.
 *
 * Purity: I/O. Listens on 127.0.0.1.
 * Reads: the examples in `packages/core/test/api-examples.ts`. All data is made up.
 */
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Endpoint } from '@koalacode/core';
import { EXAMPLES } from '../../core/test/api-examples.ts';

export interface Seen {
  endpoint: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: unknown;
}

export interface Reply {
  status?: number;
  /** A string is sent as it is. Anything else is sent as JSON. */
  body: unknown;
  delayMs?: number;
  headers?: Record<string, string>;
}

const INVITE_INVALID = {
  error: {
    code: 'tokenInvalid',
    params: { reason: 'invite-invalid' },
    message: 'This invite link has expired or was already used.',
    next: 'Ask the room owner for a new invite link, then run `koala join <invite-link>`.',
  },
};

/**
 * A proxy on loopback that records what reaches it and passes nothing on. `env` names it the way
 * Node reads a proxy from the environment when `NODE_USE_ENV_PROXY` is set (issue #85).
 */
export async function startProxy() {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    response.writeHead(502).end();
  });
  server.on('connect', (request, socket) => {
    seen.push(`CONNECT ${request.url}`);
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env: Record<string, string> = { NODE_USE_ENV_PROXY: '1', NO_PROXY: '', no_proxy: '' };
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) env[name] = url;
  return {
    seen,
    env,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/**
 * `keepAlive: false` closes each connection after its answer, so no request can be sent on one the
 * stub is about to close. A busy machine can make that race likely (issue #68).
 */
export async function startStub({ keepAlive = true }: { keepAlive?: boolean } = {}) {
  const seen: Seen[] = [];
  const replies = new Map<string, Reply>();
  const usedInvites = new Set<string>();
  const routes = (Object.keys(EXAMPLES) as Endpoint[]).map((endpoint) => {
    const [method, path = ''] = endpoint.split(' ');
    return { endpoint, method, pattern: new RegExp(`^${path.replace('{id}', '[^/]+')}$`) };
  });
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const path = request.url ?? '';
      const pathname = path.split('?')[0] ?? '';
      const route = routes.find((r) => r.method === request.method && r.pattern.test(pathname));
      const text = Buffer.concat(chunks).toString('utf8');
      seen.push({
        endpoint: route?.endpoint ?? `${request.method} ${pathname}`,
        path,
        headers: request.headers,
        body: text === '' ? null : JSON.parse(text),
      });
      let reply = (route && replies.get(route.endpoint)) ?? {
        status: route ? 200 : 404,
        body: route ? EXAMPLES[route.endpoint].response : {},
      };
      // An invite code works once (api-v1, `POST /v1/join`).
      if (route?.endpoint === 'POST /v1/join' && (reply.status ?? 200) === 200) {
        const { inviteCode } = JSON.parse(text) as { inviteCode: string };
        if (usedInvites.has(inviteCode)) reply = { status: 401, body: INVITE_INVALID };
        usedInvites.add(inviteCode);
      }
      setTimeout(() => {
        response.writeHead(reply.status ?? 200, {
          'content-type': 'application/json',
          ...(keepAlive ? {} : { connection: 'close' }),
          ...reply.headers,
        });
        response.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
      }, reply.delayMs ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    replies,
    usedInvites,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
