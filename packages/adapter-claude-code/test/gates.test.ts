/**
 * KC-223. I/O. Reads local workspace modules and synthetic hook fixtures, loopback only.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXAMPLES } from '../../core/test/api-examples.ts';

import { AGENT, denial, output, SESSION, setup } from './support.ts';

test('a sub-agent decision carries the root session and its own id', async (t) => {
  const s = await setup(t);
  await s.run('PreToolUse/subagent-read');
  const calls = s.sent('POST /v1/decide');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.headers['koala-session'], SESSION);
  assert.equal(calls[0]?.headers['koala-subagent'], AGENT);
});

test('a root edit asks the room under its session and honors a denial', async (t) => {
  const s = await setup(t);
  s.script('POST /v1/decide', denial('roleDenied'));
  const result = await s.run('PreToolUse/edit');
  assert.equal(s.sent('POST /v1/decide')[0]?.headers['koala-session'], SESSION);
  assert.equal(output(result)?.permissionDecision, 'deny');
});

test('a closed room blocks reads during an outage', async (t) => {
  const s = await setup(t);
  s.stub.replies.set('POST /v1/sessions', {
    body: { ...EXAMPLES['POST /v1/sessions'].response, failMode: 'closed' },
  });
  await s.run('SessionStart/startup');
  s.outage();
  assert.equal(output(await s.run('PreToolUse/read'))?.permissionDecision, 'deny');
});

test('an unlinked child cannot ask for a decision as the root', async (t) => {
  const s = await setup(t);
  s.script('POST /v1/sessions/{id}/subagents', {
    status: 403,
    body: { error: { code: 'principalUnresolved', params: { reason: 'unknown-subagent' } } },
  });
  assert.equal(output(await s.run('PreToolUse/subagent-read'))?.permissionDecision, 'deny');
  assert.equal(s.sent('POST /v1/decide').length, 0);
});
