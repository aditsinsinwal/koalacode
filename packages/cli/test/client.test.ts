/**
 * KC-210. The API client, against the stub server.
 *
 * Purity: I/O. Loopback only.
 * Reads: only its fixtures.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, test } from 'node:test';
import { describeFailure } from '@koalacode/core';
import { type ClientOptions, createClient } from 'koalacode/client';
import { EXAMPLES } from '../../core/test/api-examples.ts';
import { startStub } from './stub-server.ts';

// Assembled, so the credential scanner does not take it for a real token.
const TOKEN = `kc_${'canary'.repeat(6)}`;

const stub = await startStub();
after(() => stub.close());
beforeEach(() => {
  stub.seen.length = 0;
  stub.replies.clear();
});

const client = (more: Partial<ClientOptions> = {}) =>
  createClient({ serverUrl: stub.url, token: TOKEN, client: 'claude-code', ...more });

describe('API client', () => {
  test('sends the contract headers and returns the body', async () => {
    const result = await client({
      sessionId: 's_1',
      subagentId: 'sa_1',
      correlationId: 'c_1',
      model: 'some-model',
    }).call('GET /v1/status');
    assert.deepEqual(result, { ok: true, value: EXAMPLES['GET /v1/status'].response });
    const headers = stub.seen[0]?.headers ?? {};
    assert.equal(headers['authorization'], `Bearer ${TOKEN}`);
    assert.equal(headers['koala-version'], '1.0');
    assert.equal(headers['koala-client'], 'claude-code');
    assert.equal(headers['koala-session'], 's_1');
    assert.equal(headers['koala-subagent'], 'sa_1');
    assert.equal(headers['koala-correlation'], 'c_1');
    assert.equal(headers['koala-model'], 'some-model');
  });

  test('fills in the path id, the query and the body', async () => {
    await client().call('PATCH /v1/tasks/{id}', { id: 't_1', body: { state: 'done' } });
    await client().call('GET /v1/events', { query: { after: 'e_1', limit: 2 } });
    assert.equal(stub.seen[0]?.path, '/v1/tasks/t_1');
    assert.deepEqual(stub.seen[0]?.body, { state: 'done' });
    assert.equal(stub.seen[1]?.path, '/v1/events?after=e_1&limit=2');
  });

  test('sends no token where the contract needs none', async () => {
    await client().call('GET /v1/health');
    assert.equal(stub.seen[0]?.headers['authorization'], undefined);
  });

  test('refuses an id that is not an id, without sending it', async () => {
    const result = await client().call('GET /v1/approvals/{id}', { id: '../export' });
    assert.equal(!result.ok && result.error.code, 'invalidInput');
    const header = await client({ sessionId: 'a\nb' }).call('GET /v1/status');
    assert.equal(!header.ok && header.error.code, 'invalidInput');
    assert.equal(stub.seen.length, 0);
  });

  test('refuses an id that redaction would change, as core does (#81)', async () => {
    // The shape of an id, but also of a token, so the room would never see it as it is.
    const unsafe = ['k', 'c', '_', 'x'.repeat(43)].join('');
    const path = await client().call('GET /v1/approvals/{id}', { id: unsafe });
    assert.equal(!path.ok && path.error.code, 'invalidInput');
    for (const field of ['sessionId', 'subagentId', 'correlationId'] as const) {
      const header = await client({ [field]: unsafe }).call('GET /v1/status');
      assert.equal(!header.ok && header.error.code, 'invalidInput', field);
    }
    assert.equal(stub.seen.length, 0);
  });

  test('keeps a denial, including one with a code it does not know', async () => {
    const error = { code: 'somethingNew', params: { a: 1 }, message: 'No.', next: 'Wait.' };
    stub.replies.set('GET /v1/status', { status: 418, body: { error: { ...error, extra: 1 } } });
    assert.deepEqual(await client().call('GET /v1/status'), { ok: false, error });
  });

  test('ignores response fields it does not know', async () => {
    stub.replies.set('GET /v1/goal', { body: { goal: null, later: true } });
    const result = await client().call('GET /v1/goal');
    assert.equal(result.ok && result.value.goal, null);
  });

  const unreachable = (reason: 'no-connection' | 'timeout' | 'server-error') => {
    const params = { reason, failMode: null };
    return {
      ok: false,
      error: {
        code: 'roomUnreachable',
        params,
        ...describeFailure({ code: 'roomUnreachable', params }),
      },
    };
  };

  test('reports a garbled answer as roomUnreachable', async () => {
    for (const reply of [
      { body: '<html>' },
      { body: '[1]' },
      { body: 'null' },
      { status: 500, body: { oops: true } },
      { status: 302, body: '', headers: { location: '/v1/health' } },
    ]) {
      stub.replies.set('GET /v1/status', reply);
      const result = await client().call('GET /v1/status');
      assert.equal(!result.ok && result.error.code, 'roomUnreachable', JSON.stringify(reply));
    }
  });

  test('gives up after the timeout', async () => {
    stub.replies.set('GET /v1/status', { body: {}, delayMs: 500 });
    assert.deepEqual(
      await client({ timeoutMs: 20 }).call('GET /v1/status'),
      unreachable('timeout'),
    );
  });

  test('reports a failed connection without the token or the cause', async () => {
    const fetch = () => Promise.reject(new TypeError(`bad header Bearer ${TOKEN}`));
    assert.deepEqual(await client({ fetch }).call('GET /v1/status'), unreachable('no-connection'));
  });

  test('removes the token from anything the server echoes', async () => {
    stub.replies.set('GET /v1/status', {
      status: 401,
      body: {
        error: { code: 'tokenInvalid', params: { got: TOKEN }, message: TOKEN, next: TOKEN },
      },
    });
    stub.replies.set('GET /v1/goal', { body: { goal: { text: TOKEN } } });
    const results = [await client().call('GET /v1/status'), await client().call('GET /v1/goal')];
    assert.ok(!JSON.stringify(results).includes(TOKEN));
  });

  test('uses plain http only for loopback unless told otherwise', async () => {
    let calls = 0;
    const fetch = () => {
      calls += 1;
      return Promise.resolve(new Response('{"goal":null}'));
    };
    const goal = (serverUrl: string, allowPlainHttp?: boolean) =>
      client({ serverUrl, fetch, allowPlainHttp }).call('GET /v1/goal');
    for (const url of [
      'http://room.example',
      'http://10.0.0.2:4000',
      'http://127.0.0.1.example',
      'ftp://127.0.0.1',
      `https://user:pw@room.example`,
      'not a url',
    ]) {
      const result = await goal(url);
      assert.equal(!result.ok && result.error.code, 'invalidInput', url);
    }
    assert.equal(calls, 0);
    for (const url of ['http://localhost:1', 'http://[::1]:1', 'https://room.example']) {
      assert.equal((await goal(url)).ok, true, url);
    }
    assert.equal((await goal('http://room.example', true)).ok, true);
  });
});
