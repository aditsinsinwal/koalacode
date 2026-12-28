/**
 * KC-233. I/O with a loopback room. Reads synthetic command replies.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { room } from './everyday-room.ts';

test('people decide requests, inspect status and release claims', async (t) => {
  const { call, fail, execute, secondClient, env } = await room(t);
  for (const name of ['approve', 'deny']) {
    const lease = await call<{ id: string; state: string }>('claim', `src/${name}/**`);
    assert.equal(lease.state, 'pending');
    const request = await secondClient.call('POST /v1/approvals', {
      body: { subject: { actionClass: 'lease-break', leaseId: lease.id } },
    });
    assert.ok(request.ok, JSON.stringify(request));
    const id = request.value.id;
    const shown = await execute('status');
    for (const text of ['sample', 'owner', lease.id, id, 'unread nudges'])
      assert.ok(shown.stdout.includes(text), shown.stdout);
    for (const key of ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID']) {
      env[key] = 'session';
      const refusal = await fail(name, id);
      assert.deepEqual(refusal['params'], { reason: 'person-only' });
      delete env[key];
    }
    assert.equal((await call(name, id))['state'], name === 'approve' ? 'approved' : 'denied');
    await call('release', lease.id);
    assert.deepEqual((await call('status'))['leases'], []);
  }
  assert.match(String((await fail('claim'))['next']), /koala claim/);
  env['CLAUDE_CODE_SESSION_ID'] = 'unregistered';
  assert.equal((await fail('claim', 'other'))['code'], 'principalUnresolved');
});
