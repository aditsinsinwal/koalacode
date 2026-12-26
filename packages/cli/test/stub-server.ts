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

export async function startStub() {
  const seen: Seen[] = [];
  const replies = new Map<string, Reply>();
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
      const reply = (route && replies.get(route.endpoint)) ?? {
        status: route ? 200 : 404,
        body: route ? EXAMPLES[route.endpoint].response : {},
      };
      setTimeout(() => {
        response.writeHead(reply.status ?? 200, {
          'content-type': 'application/json',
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
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
