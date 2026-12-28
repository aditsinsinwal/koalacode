/**
 * KC-233. Project memory commands against the in-process room.
 * Purity: I/O in a sandbox and over loopback.
 * Reads: synthetic CLI output.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Decision, Task } from '@koalacode/core';
import { room } from './everyday-room.ts';

test('goal, decisions and the full brief use shared room memory', async (t) => {
  const { call, fail } = await room(t);
  const goal = await call('goal', 'set', 'Ship a demo');
  assert.deepEqual(await call('goal'), goal);
  const decision = await call<Decision>('decisions', 'add', 'Demo policy', 'Use sample data');
  assert.equal(decision.title, 'Demo policy');
  assert.equal(decision.text, 'Use sample data');
  assert.deepEqual((await call('decisions', 'list'))['items'], [decision]);
  const { text } = await call<{ text: string }>('brief');
  assert.match(text, /Ship a demo/);
  assert.match(text, /Demo policy/);
  await fail('goal', 'replace', 'Another goal');
  await fail('decisions', 'replace', 'Title', 'Text');
});

test('task updates preserve fields and reject invalid edits', async (t) => {
  const { call, fail } = await room(t);
  const task = await call<Task>(
    'tasks',
    'add',
    'Make demo',
    '--text',
    'First draft',
    '--glob',
    'demo/**',
  );
  assert.equal(task.title, 'Make demo');
  assert.equal(task.text, 'First draft');
  assert.deepEqual(task.globs, ['demo/**']);
  await fail('tasks', 'add', 'Another', '--state', 'done');
  await fail('tasks', 'update', task.id, '--title', 'Wrong', '--state', 'invalid');
  assert.match(String((await fail('tasks', 'update', task.id))['next']), /koala tasks update/);
  assert.deepEqual((await call('tasks'))['items'], [task]);
  const updated = await call<Task>(
    'tasks',
    'update',
    task.id,
    '--state',
    'done',
    '--title',
    'Demo ready',
  );
  assert.equal(updated.state, 'done');
  assert.equal(updated.title, 'Demo ready');
  assert.equal(updated.text, task.text);
  assert.deepEqual((await call('tasks', 'list'))['items'], [updated]);
});
