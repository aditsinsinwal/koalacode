/**
 * KC-233. Two members exchanging work and notes.
 *
 * Purity: I/O through a temporary room on loopback.
 * Reads: synthetic room responses.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Handoff, Nudge, ResponseOf } from '@koalacode/core';
import { room } from './everyday-room.ts';

test('nudge resolves a name and delivers one private note to the recipient', async (t) => {
  const { call, secondName, secondMemberId, secondCall, fail } = await room(t);
  assert.match(
    String((await fail('nudge', 'missing-member', 'Check the task.'))['next']),
    /unique name/,
  );
  const sent = await call<Nudge>('nudge', secondName, 'Check the task.');
  assert.equal(sent.toMemberId, secondMemberId);
  assert.equal(sent.channel, 'private');
  assert.equal(sent.text, 'Check the task.');
  const notes = await secondCall<ResponseOf<'GET /v1/nudges'>>('nudge', 'list');
  assert.deepEqual(notes.items, [sent]);
});

test('handoff needs confirmation before sharing and the recipient accepts it', async (t) => {
  const { call, secondMemberId, secondCall, fail } = await room(t);
  const send = [
    'handoff',
    'send',
    secondMemberId,
    '--done',
    'Added tests.',
    '--remaining',
    'Review them.',
    '--questions',
    'Which inputs?',
    '--branch',
    'demo-task',
    '--worktree',
    'demo',
    '--commit',
    'abc1234',
  ];
  await fail(...send);
  await fail(...send, '--confirm', '--client', 'unknown');
  const before = await secondCall<ResponseOf<'GET /v1/handoffs'>>('handoff', 'list');
  assert.deepEqual(before.items, []);
  const sent = await call<Handoff>(...send, '--confirm', '--client', 'codex');
  assert.deepEqual(sent.to, { memberId: secondMemberId, client: 'codex' });
  assert.equal(sent.draftedBy, 'member');
  assert.equal(sent.done, 'Added tests.');
  assert.equal(sent.remaining, 'Review them.');
  assert.equal(sent.openQuestions, 'Which inputs?');
  assert.equal(sent.branch, 'demo-task');
  assert.equal(sent.worktree, 'demo');
  assert.equal(sent.commit, 'abc1234');
  const listed = await secondCall<ResponseOf<'GET /v1/handoffs'>>('handoff', 'list');
  assert.deepEqual(listed.items, [sent]);
  const accepted = await secondCall<ResponseOf<'POST /v1/handoffs/{id}/accept'>>(
    'handoff',
    'accept',
    sent.id,
  );
  assert.equal(accepted.handoff.id, sent.id);
  assert.equal(accepted.handoff.state, 'accepted');
});

test('an agent cannot send a handoff, with or without --confirm', async (t) => {
  const { execute, client, env, memberId, secondMemberId, secondCall, fail, call } = await room(t);
  const sessionId = 'agent-session-01';
  const registered = await client.call('POST /v1/sessions', {
    body: { sessionId, client: 'claude-code', model: 'unknown', worktree: null, branch: null },
  });
  assert.ok(registered.ok, JSON.stringify(registered));
  env['CLAUDE_CODE_SESSION_ID'] = sessionId;
  const send = [
    'handoff',
    'send',
    secondMemberId,
    '--done',
    'Added tests.',
    '--remaining',
    'Review them.',
    '--questions',
    'Which inputs?',
  ];
  for (const confirm of [['--confirm'], []]) {
    const refusal = await fail(...send, ...confirm);
    assert.equal(refusal['code'], 'roleDenied');
    assert.deepEqual(refusal['params'], { reason: 'person-only' });
  }
  const listed = await secondCall<ResponseOf<'GET /v1/handoffs'>>('handoff', 'list');
  assert.deepEqual(listed.items, []);
  assert.deepEqual((await call<ResponseOf<'GET /v1/handoffs'>>('handoff', 'list')).items, []);
  assert.equal((await execute('handoff', 'list')).exit, 0);
  // A person's handoff to this member can still be accepted in the agent session.
  const sent = await secondCall<Handoff>(
    'handoff',
    'send',
    memberId,
    '--done',
    'Added tests.',
    '--remaining',
    'Review them.',
    '--questions',
    'Which inputs?',
    '--confirm',
  );
  const accepted = await call<ResponseOf<'POST /v1/handoffs/{id}/accept'>>(
    'handoff',
    'accept',
    sent.id,
  );
  assert.equal(accepted.handoff.state, 'accepted');
});
