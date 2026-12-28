/**
 * KC-224, issue #85. The part of `fetch` that `createClient` uses, on `node:http` and `node:https`.
 * `createClient` sends with it unless told otherwise: a process's first `fetch` takes about 40 ms
 * longer (issue #63), and `fetch` can follow a proxy named in the environment (issue #85).
 *
 * Purity: I/O. Sends one request to the URL it is given and to nothing else.
 * Reads: only its arguments. Certificates are checked against Node's roots and
 * `NODE_EXTRA_CA_CERTS`, as `fetch` does, but always: `NODE_TLS_REJECT_UNAUTHORIZED=0` does not turn
 * the check off. It ignores proxy settings in the environment.
 *
 * Like `fetch` with `redirect: 'error'`, it never follows a redirect and fails on one instead.
 */
import type { Agent } from 'node:http';

export interface SendInit {
  method: string;
  headers: Record<string, string>;
  signal: AbortSignal;
  /** Only `error`: a redirect could carry the token somewhere else. */
  redirect: 'error';
  body?: string;
}

export interface Answer {
  status: number;
  text(): Promise<string>;
}

/** What `createClient` needs. `globalThis.fetch` is one. */
export type Send = (url: string, init: SendInit) => Promise<Answer>;

/** The most an answer may have, in bytes. The longest page of the contract is far smaller. */
export const ANSWER_BYTES = 4 * 1024 * 1024;

export class AnswerTooLarge extends Error {
  constructor() {
    super('The answer is too large.');
    this.name = 'AnswerTooLarge';
  }
}

/** The statuses at which `fetch` with `redirect: 'error'` fails, with or without a `Location`. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * One agent of our own for each protocol. Node's default agents follow `HTTP_PROXY` when
 * `NODE_USE_ENV_PROXY` is set, and over plain http the proxy would see the whole request, token
 * included. These go only to the URL they are given.
 */
const agents = new Map<string, Agent>();

async function connector(protocol: 'http:' | 'https:') {
  // Loaded when needed, so a hook that speaks plain http never loads TLS.
  const http = protocol === 'https:' ? await import('node:https') : await import('node:http');
  let agent = agents.get(protocol);
  if (agent === undefined) {
    agent = new http.Agent({ keepAlive: true });
    agents.set(protocol, agent);
  }
  return { agent, request: http.request };
}

/** Reads the whole answer, but stops as soon as it is larger than `maxBytes`. */
export function createSend(maxBytes = ANSWER_BYTES): Send {
  return async (url, init) => {
    const target = new URL(url);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      throw new TypeError('unsupported protocol');
    }
    const { agent, request } = await connector(target.protocol);
    init.signal.throwIfAborted();

    const headers = { ...init.headers };
    if (init.body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(init.body));

    return new Promise<Answer>((resolve, reject) => {
      let settled = false;
      const finish = () => {
        settled = true;
        init.signal.removeEventListener('abort', onAbort);
      };
      const fail = (error: unknown) => {
        if (settled) return;
        finish();
        req.destroy();
        reject(error);
      };
      const onAbort = () => fail(init.signal.reason);

      // Set, not left to the default, which `NODE_TLS_REJECT_UNAUTHORIZED=0` turns off: the token
      // would go to whoever answers. A private CA still works through `NODE_EXTRA_CA_CERTS`.
      const tls = target.protocol === 'https:' ? { rejectUnauthorized: true } : {};
      const req = request(target, { method: init.method, headers, agent, ...tls });
      init.signal.addEventListener('abort', onAbort, { once: true });
      req.on('error', fail);
      // Also a `101` or another answer that Node hands over without a body.
      req.on('close', () => fail(new TypeError('the connection closed')));
      req.on('response', (res) => {
        res.on('error', fail);
        res.on('close', () => fail(new TypeError('the answer ended early')));
        if (REDIRECTS.has(res.statusCode ?? 0)) {
          fail(new TypeError('redirected'));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) fail(new AnswerTooLarge());
          else chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          finish();
          // As `Response.text()` decodes: UTF-8, without a byte order mark.
          const text = new TextDecoder().decode(Buffer.concat(chunks));
          resolve({ status: res.statusCode ?? 0, text: async () => text });
        });
      });
      req.end(init.body);
    });
  };
}
