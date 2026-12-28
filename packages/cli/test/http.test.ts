/**
 * KC-224. `createSend`, the hooks' stand-in for `fetch`, against servers on loopback. Where `fetch`
 * gives an outcome today, `createSend` must give the same one.
 *
 * Purity: I/O. Loopback only. Runs `openssl` to make a certificate that only these tests trust, and
 * starts a child Node process.
 * Reads: only what it writes to its temporary folder. All data is made up.
 */
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describeFailure } from '@koalacode/core';
import { type ClientResult, createClient, createSend, type Send } from 'koalacode/client';

const TOKEN = `kc_${'synthetic'.repeat(4)}`;
const STATUS = { ok: true };
const send = createSend();

const folder = mkdtempSync(join(tmpdir(), 'kc-http-'));
after(() => rmSync(folder, { recursive: true, force: true }));

/** A certificate for 127.0.0.1, valid for a day, that nothing but these tests trusts. */
function certificate() {
  const [certFile, keyFile] = [join(folder, 'room.crt'), join(folder, 'room.key')];
  const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1'];
  args.push('-subj', '/CN=127.0.0.1', '-keyout', keyFile, '-out', certFile);
  args.push('-addext', 'subjectAltName=IP:127.0.0.1');
  const { status, stderr, error } = spawnSync('openssl', args, { encoding: 'utf8' });
  assert.equal(status, 0, `openssl made no certificate: ${error ?? stderr}`);
  return { certFile, cert: readFileSync(certFile, 'utf8'), key: readFileSync(keyFile, 'utf8') };
}

const servers: Server[] = [];
after(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});

async function listen(server: Server): Promise<number> {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

async function serve(handler: RequestListener): Promise<string> {
  return `http://127.0.0.1:${await listen(createServer(handler))}`;
}

const status = (serverUrl: string, fetch: Send, timeoutMs = 2_000) =>
  createClient({ serverUrl, token: TOKEN, client: 'claude-code', fetch, timeoutMs }).call(
    'GET /v1/status',
  );

const unreachable = (reason: 'no-connection' | 'timeout' | 'server-error'): ClientResult<never> => {
  const params = { reason, failMode: null };
  const failure = { code: 'roomUnreachable', params } as const;
  return { ok: false, error: { ...failure, ...describeFailure(failure) } };
};

const json =
  (body: unknown): RequestListener =>
  (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };

describe('createSend', () => {
  test('sends the method, headers and body, and returns the answer', async () => {
    const seen: { method: string | undefined; headers: object; body: string }[] = [];
    const url = await serve((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        seen.push({ method: request.method, headers: request.headers, body });
        response.end('﻿{"text":"café"}');
      });
    });
    const signal = AbortSignal.timeout(2_000);
    const answer = await send(`${url}/v1/x?a=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Koala-Client': 'codex' },
      body: '{"name":"é"}',
      signal,
      redirect: 'error',
    });
    assert.equal(answer.status, 200);
    // As `Response.text()` gives it: decoded, without the byte order mark.
    assert.equal(await answer.text(), '{"text":"café"}');
    const [first] = seen;
    assert.ok(first);
    assert.equal(first.method, 'POST');
    assert.equal(first.body, '{"name":"\u00e9"}');
    const headers = first.headers as Record<string, string>;
    assert.equal(headers['koala-client'], 'codex');
    // Bytes, not characters.
    assert.equal(headers['content-length'], '13');
  });

  test('gives up at the timeout, also while the answer is arriving', async () => {
    const slowStart = await serve((_request, response) => {
      setTimeout(() => json(STATUS)(_request, response), 300);
    });
    const slowBody = await serve((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"ok":');
      setTimeout(() => response.end('true}'), 300);
    });
    for (const url of [slowStart, slowBody]) {
      assert.deepEqual(await status(url, send, 30), unreachable('timeout'), url);
      assert.deepEqual(await status(url, fetch, 30), unreachable('timeout'), url);
    }
  });

  test('fails at once on a signal that has already ended', async () => {
    let requests = 0;
    const url = await serve((request, response) => {
      requests += 1;
      json(STATUS)(request, response);
    });
    const init = { method: 'GET', headers: {}, signal: AbortSignal.abort(), redirect: 'error' };
    await assert.rejects(send(url, init as Parameters<Send>[1]));
    assert.equal(requests, 0);
  });

  test('fails on a redirect, as `fetch` does, and never follows it', async () => {
    const paths: string[] = [];
    const url = await serve((request, response) => {
      paths.push(request.url ?? '');
      if (request.url === '/elsewhere') return json(STATUS)(request, response);
      response.writeHead(302, { location: '/elsewhere' });
      response.end();
    });
    const expected = unreachable('no-connection');
    assert.deepEqual(await status(url, fetch), expected);
    paths.length = 0;
    assert.deepEqual(await status(url, send), expected);
    assert.deepEqual(paths, ['/v1/status']);
  });

  test('stops reading an answer as soon as it is too large', async () => {
    const big = JSON.stringify({ ok: true, pad: 'x'.repeat(1_000_000) });
    let sent = 0;
    let closedEarly = false;
    const url = await serve((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      const pieces = big.match(/[\s\S]{1,16384}/g) ?? [];
      response.on('close', () => {
        closedEarly = sent < pieces.length;
      });
      const next = () => {
        if (response.destroyed) return;
        if (sent === pieces.length) return void response.end();
        response.write(pieces[sent++]);
        setTimeout(next, 2);
      };
      next();
    });
    assert.deepEqual(await status(url, createSend(4_096)), unreachable('server-error'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(closedEarly, 'the client kept reading');
    // Under the limit the same answer arrives whole.
    sent = 0;
    const whole = await status(url, createSend(2_000_000));
    assert.equal(whole.ok, true);
  });

  test('reports a refused connection as `fetch` does', async () => {
    const server = createServer();
    const port = await listen(server);
    server.close();
    await once(server, 'close');
    const url = `http://127.0.0.1:${port}`;
    const expected = unreachable('no-connection');
    assert.deepEqual(await status(url, fetch), expected);
    assert.deepEqual(await status(url, send), expected);
  });

  describe('over HTTPS', () => {
    const { certFile, cert, key } = certificate();
    let url = '';
    before(async () => {
      url = `https://127.0.0.1:${await listen(createSecureServer({ cert, key }, json(STATUS)))}`;
    });

    test('refuses a certificate it cannot check, as `fetch` does', async () => {
      const expected = unreachable('no-connection');
      assert.deepEqual(await status(url, fetch), expected);
      assert.deepEqual(await status(url, send), expected);
    });

    test('trusts a certificate in NODE_EXTRA_CA_CERTS', async () => {
      const module = pathToFileURL(join(import.meta.dirname, '../src/client/http.ts')).href;
      const script = `
        const { createSend } = await import(${JSON.stringify(module)});
        const init = { method: 'GET', headers: {}, signal: AbortSignal.timeout(5000), redirect: 'error' };
        const answer = await createSend()(${JSON.stringify(`${url}/v1/status`)}, init);
        process.stdout.write(String(answer.status) + ' ' + (await answer.text()));
      `;
      // What the child printed, or `failed`, so that a failure here is an assertion.
      const run = (extra: Record<string, string>) =>
        promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
          env: { ...process.env, ...extra },
          encoding: 'utf8',
          timeout: 20_000,
        }).then(
          ({ stdout }) => stdout,
          () => 'failed',
        );
      assert.equal(await run({ NODE_EXTRA_CA_CERTS: certFile }), `200 ${JSON.stringify(STATUS)}`);
      assert.equal(await run({ NODE_EXTRA_CA_CERTS: '' }), 'failed');
    });
  });
});
