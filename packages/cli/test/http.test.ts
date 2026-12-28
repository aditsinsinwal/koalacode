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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describeFailure } from '@koalacode/core';
import {
  ANSWER_BYTES,
  AnswerTooLarge,
  type ClientResult,
  createClient,
  createSend,
  type Send,
} from 'koalacode/client';

const TOKEN = `kc_${'synthetic'.repeat(4)}`;
const STATUS = { ok: true };
const send = createSend();

const folder = mkdtempSync(join(tmpdir(), 'kc-http-'));
after(() => rmSync(folder, { recursive: true, force: true }));

/** A certificate valid for a day, that nothing but these tests trusts. */
function certificate(id: string, name: string, altName: string) {
  const [certFile, keyFile] = [join(folder, `${id}.crt`), join(folder, `${id}.key`)];
  const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1'];
  args.push('-subj', `/CN=${name}`, '-keyout', keyFile, '-out', certFile);
  args.push('-addext', `subjectAltName=${altName}`);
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

/**
 * Runs `createSend` in a child Node with `env` added, since Node reads `NODE_EXTRA_CA_CERTS` and
 * `NODE_USE_ENV_PROXY` only as it starts. Gives the status and text of each URL, or `failed`, so that
 * a failure is an assertion.
 */
async function inChild(urls: string[], env: Record<string, string>): Promise<string[]> {
  const module = pathToFileURL(join(import.meta.dirname, '../src/client/http.ts')).href;
  const script = `
    const { createSend } = await import(${JSON.stringify(module)});
    const results = [];
    for (const url of process.argv.slice(1)) {
      const init = { method: 'GET', headers: { Authorization: 'Bearer ${TOKEN}' }, signal: AbortSignal.timeout(5000), redirect: 'error' };
      results.push(await createSend()(url, init).then(
        async (answer) => answer.status + ' ' + (await answer.text()),
        () => 'failed',
      ));
    }
    process.stdout.write(JSON.stringify(results));
  `;
  return promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, ...urls], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 20_000,
  }).then(
    ({ stdout }) => JSON.parse(stdout),
    () => urls.map(() => 'child failed'),
  );
}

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

  test('answers of 4 MiB and no more', async () => {
    const MIB4 = 4 * 1024 * 1024;
    assert.equal(ANSWER_BYTES, MIB4);
    const answer = (bytes: number) =>
      JSON.stringify({ ok: true, pad: 'x'.repeat(bytes - '{"ok":true,"pad":""}'.length) });
    let size = 0;
    const url = await serve((_request, response) => void response.end(answer(size)));
    const init = () => ({
      method: 'GET',
      headers: {},
      signal: AbortSignal.timeout(5_000),
      redirect: 'error' as const,
    });
    size = MIB4;
    // The length, or the name of the error, so that a failure here is an assertion.
    const outcome = () =>
      send(url, init()).then(
        async (answer) => (await answer.text()).length,
        (error: Error) => error.name,
      );
    assert.equal(await outcome(), MIB4);
    size = MIB4 + 1;
    assert.equal(await outcome(), new AnswerTooLarge().name);
  });

  test('refuses an answer cut off before its end', async () => {
    const url = await serve((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
      response.write(JSON.stringify(STATUS));
      setTimeout(() => response.destroy(), 20);
    });
    assert.deepEqual(await status(url, send), unreachable('no-connection'));
  });

  test('ends on an answer that has no body, such as a 101', async () => {
    const server = createServer();
    server.on('upgrade', (_request, socket) => {
      socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n');
    });
    const url = `http://127.0.0.1:${await listen(server)}`;
    const init = {
      method: 'GET',
      headers: { Connection: 'Upgrade', Upgrade: 'x' },
      signal: AbortSignal.timeout(2_000),
      redirect: 'error' as const,
    };
    // Not the timeout: it ends as soon as the connection does.
    await assert.rejects(send(url, init), (error) => error instanceof TypeError);
  });

  test('never sends through a proxy named in the environment', async () => {
    const proxied: string[] = [];
    const proxy = createServer((request, response) => {
      proxied.push(`${request.method} ${request.url}`);
      response.end('{"ok":"proxy"}');
    });
    proxy.on('connect', (request, socket) => {
      proxied.push(`CONNECT ${request.url}`);
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    });
    const proxyUrl = `http://127.0.0.1:${await listen(proxy)}`;
    const room = await serve(json(STATUS));
    const env: Record<string, string> = { NODE_USE_ENV_PROXY: '1', NO_PROXY: '', no_proxy: '' };
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'])
      env[name] = proxyUrl;
    assert.deepEqual(await inChild([`${room}/v1/status`], env), [`200 ${JSON.stringify(STATUS)}`]);
    assert.deepEqual(proxied, []);
  });

  describe('over HTTPS', () => {
    const room = certificate('room', '127.0.0.1', 'IP:127.0.0.1');
    const other = certificate('other', 'other.example', 'DNS:other.example');
    const bundle = join(folder, 'both.crt');
    writeFileSync(bundle, room.cert + other.cert);
    let url = '';
    let otherUrl = '';
    let otherRequests = 0;
    before(async () => {
      const { cert, key } = room;
      url = `https://127.0.0.1:${await listen(createSecureServer({ cert, key }, json(STATUS)))}`;
      const misnamed = createSecureServer(other, (request, response) => {
        otherRequests += 1;
        json(STATUS)(request, response);
      });
      otherUrl = `https://127.0.0.1:${await listen(misnamed)}`;
    });

    test('refuses a certificate it cannot check, as `fetch` does', async () => {
      const expected = unreachable('no-connection');
      assert.deepEqual(await status(url, fetch), expected);
      assert.deepEqual(await status(url, send), expected);
    });

    test('trusts a certificate in NODE_EXTRA_CA_CERTS, but only for its own name', async () => {
      const urls = [`${url}/v1/status`, `${otherUrl}/v1/status`];
      assert.deepEqual(await inChild(urls, { NODE_EXTRA_CA_CERTS: bundle }), [
        `200 ${JSON.stringify(STATUS)}`,
        'failed',
      ]);
      assert.equal(otherRequests, 0);
      assert.deepEqual(await inChild(urls, { NODE_EXTRA_CA_CERTS: '' }), ['failed', 'failed']);
    });

    test('checks certificates even with NODE_TLS_REJECT_UNAUTHORIZED=0', async () => {
      const urls = [`${url}/v1/status`, `${otherUrl}/v1/status`];
      const off = { NODE_TLS_REJECT_UNAUTHORIZED: '0', NODE_EXTRA_CA_CERTS: '' };
      assert.deepEqual(await inChild(urls, off), ['failed', 'failed']);
      assert.deepEqual(await inChild(urls, { ...off, NODE_EXTRA_CA_CERTS: bundle }), [
        `200 ${JSON.stringify(STATUS)}`,
        'failed',
      ]);
      assert.equal(otherRequests, 0);
    });
  });
});
