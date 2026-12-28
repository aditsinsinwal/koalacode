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

test('an edit may have 64 path parts but no more', async (t) => {
  const s = await setup(t);
  const path = Array(64).fill('d').join('/');
  const edit = (file_path: string) => s.run('PreToolUse/edit', { tool_input: { file_path } });
  assert.equal((await edit(path)).stdout, '');
  const result = output(await edit(`${path}/d`));
  assert.equal(result?.permissionDecision, 'deny');
  assert.match(String(result?.permissionDecisionReason), /64 parts.*Shorten/);
  assert.deepEqual(
    s.bodies('POST /v1/decide').map((b) => b.paths),
    [[path]],
  );
});

test('an edit or write on the repository folder itself is refused in words (#88)', async (t) => {
  const s = await setup(t);
  for (const tool of ['edit', 'write']) {
    for (const file_path of [s.repo, `${s.repo}/`, '.', 'src/..']) {
      const result = output(await s.run(`PreToolUse/${tool}`, { tool_input: { file_path } }));
      assert.equal(result?.permissionDecision, 'deny', `${tool} ${file_path}`);
      assert.match(
        String(result?.permissionDecisionReason),
        /repository folder itself.*Name the files/,
      );
    }
  }
  assert.equal(s.sent('POST /v1/decide').length, 0);
  // A file in that folder is still asked about.
  await s.run('PreToolUse/write', { tool_input: { file_path: 'a.ts', content: 'x' } });
  assert.deepEqual(
    s.bodies('POST /v1/decide').map((b) => b.paths),
    [['a.ts']],
  );
});

test('a write on the repository folder is refused even when an open room is unreachable (#92)', async (t) => {
  const s = await setup(t);
  s.stub.replies.set('POST /v1/sessions', {
    body: { ...EXAMPLES['POST /v1/sessions'].response, failMode: 'open' },
  });
  await s.run('SessionStart/startup');
  s.outage();
  const root = { tool_input: { file_path: s.repo, content: 'x' } };
  const file = { tool_input: { file_path: 'a.ts', content: 'x' } };
  // A known session, a new one that must register first, and a sub-agent not yet linked.
  for (const change of [
    {},
    { session_id: 'example-session-02' },
    { agent_id: 'agent-example02' },
  ]) {
    const label = JSON.stringify(change);
    const open = await s.run('PreToolUse/write', { ...change, ...file });
    assert.deepEqual([open.exitCode, open.stdout], [0, ''], label);
    const result = output(await s.run('PreToolUse/write', { ...change, ...root }));
    assert.equal(result?.permissionDecision, 'deny', label);
    assert.match(String(result?.permissionDecisionReason), /repository folder itself/, label);
  }
});

for (const field of ['session_id', 'agent_id']) {
  for (const tool of ['read', 'edit']) {
    test(`block a ${tool} with a redacted ${field} before asking the room`, async (t) => {
      const s = await setup(t);
      const unsafe = ['k', 'c', '_', 'x'.repeat(43)].join('');
      const result = await s.run(`PreToolUse/${tool}`, { [field]: unsafe });
      assert.equal(result.exitCode, 2);
      assert.equal(s.stub.seen.length, 0);
      assert.ok(!result.stdout.includes(unsafe));
      assert.ok(!result.stderr.includes(unsafe));
    });
  }
}

test('replace a tool id that core would redact before asking the room', async (t) => {
  const s = await setup(t);
  const unsafe = ['k', 'c', '_', 'x'.repeat(43)].join('');
  await s.run('PreToolUse/edit', { tool_use_id: unsafe }, { randomId: () => 'replacement' });
  assert.equal(s.bodies('POST /v1/decide')[0]?.callId, 'replacement');
});

test('people-only koala commands are refused, behind wrappers and outside any room (#131)', async (t) => {
  const s = await setup(t);
  const notConnected = async () => ({ ok: false as const, code: 'notConnected' });
  for (const [tool_name, command] of [
    ['Bash', 'koala approve p_1'],
    ['Bash', 'env -u CLAUDECODE -u CLAUDE_CODE_SESSION_ID koala approve p_1'],
    ['Bash', "sh -c 'command koala deny p_1'"],
    ['PowerShell', '& koala approve p_1'],
    ['Monitor', 'exec koala approve p_1'],
  ] as const) {
    for (const over of [{}, { connect: notConnected }]) {
      const result = await s.run('PreToolUse/bash', { tool_name, tool_input: { command } }, over);
      const out = output(result);
      assert.equal(out?.permissionDecision, 'deny', command);
      assert.match(out?.permissionDecisionReason, /is for people only/, command);
      assert.match(out?.permissionDecisionReason, /in their own terminal/, command);
    }
  }
  // The room is never asked: the refusal comes first, whatever the room would say.
  assert.equal(s.stub.seen.length, 0);
  // An everyday command still goes to the room.
  await s.run('PreToolUse/bash', { tool_input: { command: 'koala status' } });
  assert.equal(s.sent('POST /v1/decide').length, 1);
});
