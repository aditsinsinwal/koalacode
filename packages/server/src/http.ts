/**
 * KC-111. KC-130. Finds the endpoint of a request, reads its body and writes its answer.
 *
 * Reads and writes: the request and the response it is given.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import { ENDPOINTS, type Endpoint, type Failure, HTTP_STATUS, LIMITS } from '@koalacode/core';

import { errorBody, type Refusal, refuse, refuseInput } from './refusal.ts';

export interface Target {
  endpoint: Endpoint;
  /** As it was sent, or `undefined` when the path of the endpoint has none. */
  id: string | undefined;
  query: string;
}

const PATHS = (Object.keys(ENDPOINTS) as Endpoint[]).map((endpoint) => ({
  endpoint,
  pattern: new RegExp(`^${endpoint.replace('{id}', '([^/]+)')}$`),
}));

/** Compares the path as it was sent, so every other way to write it is not found. */
export function findTarget({ method = '', url = '' }: IncomingMessage): Target {
  const cut = url.indexOf('?');
  const path = cut === -1 ? url : url.slice(0, cut);
  for (const { endpoint, pattern } of PATHS) {
    const match = pattern.exec(`${method} ${path}`);
    if (match !== null) return { endpoint, id: match[1], query: cut === -1 ? '' : url.slice(cut) };
  }
  return refuse({ code: 'notFound', params: { what: 'endpoint' } });
}

const JSON_TYPE = /^application\/json\s*(?:;\s*charset="?utf-8"?\s*)?$/i;

/** The parsed body, or `undefined` when there is none. */
export async function readJson(request: IncomingMessage): Promise<unknown> {
  const bytes = await readBytes(request);
  if (bytes.length === 0) return undefined;
  const body = parseJson(bytes);
  const type = request.headers['content-type'];
  if (!type) return refuseInput('Content-Type', 'missing');
  return JSON_TYPE.test(type) ? body : refuseInput('Content-Type', 'not-allowed');
}

function parseJson(bytes: Buffer): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return refuseInput(null, 'not-json');
  }
}

/** Stops at the limit and leaves the rest, without closing the connection. */
export async function readBytes(
  request: IncomingMessage,
  limit: number = LIMITS.bodyBytes,
): Promise<Buffer> {
  if (Number(request.headers['content-length'] ?? 0) > limit) {
    refuseInput(null, 'too-large');
  }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > limit) refuseInput(null, 'too-large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

export function sendResult(response: ServerResponse, result: object): void {
  send(response, 200, result);
}

export function sendRefusal(response: ServerResponse, { failure }: Refusal): void {
  setRetryAfter(response, failure);
  send(response, HTTP_STATUS[failure.code], { error: errorBody(failure) });
}

export function setRetryAfter(response: ServerResponse, failure: Failure): void {
  if (failure.code !== 'rateLimited') return;
  response.setHeader('Retry-After', failure.params.retryAfterSeconds);
}

function send(response: ServerResponse, status: number, body: object): void {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.end(JSON.stringify(body));
}
