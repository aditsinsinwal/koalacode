/**
 * KC-223. I/O. Reads local workspace modules and synthetic hook fixtures, loopback only.
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { EXAMPLES } from '../../core/test/api-examples.ts';

// Mutant copies have no node_modules links. Resolve workspace exports inside the copy.
const entries = new Map([
  ['@koalacode/core', '../../core/src/index.ts'],
  ['@koalacode/mcp', '../../mcp/src/index.ts'],
  ['koalacode/client', '../../cli/src/client/index.ts'],
  ['koalacode/config', '../../cli/src/config/index.ts'],
  ['koalacode/errors', '../../cli/src/errors.ts'],
]);
const hooks = registerHooks({
  resolve(name, context, next) {
    const entry = entries.get(name);
    return next(entry ? new URL(entry, import.meta.url).href : name, context);
  },
});
const { setup, SESSION, AGENT, denial, output } = await import('./support.ts');
hooks.deregister();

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
