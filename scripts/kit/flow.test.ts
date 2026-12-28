/**
 * Issue #122. Each state of a task has one next step, and a fact git could not tell is written as
 * unknown. Pure.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type FlowState, nextStep, renderNext, TASK_ID } from './flow.ts';

const ready: FlowState = {
  branch: 'room/KC-001-x',
  task: 'KC-001',
  dirty: false,
  ahead: 2,
  behind: 0,
  verify: 'fast',
  failedChecks: [],
  pushed: true,
};
const step = (change: Partial<FlowState>) => nextStep({ ...ready, ...change }).id;

test('a task moves from start to waiting one step at a time', () => {
  assert.equal(step({ branch: 'main', task: undefined }), 'start');
  assert.equal(step({ branch: 'room/x', task: undefined }), 'name');
  assert.equal(step({ ahead: undefined, behind: undefined }), 'fetch');
  assert.equal(step({ ahead: 0, verify: 'none', pushed: undefined }), 'build');
  assert.equal(step({ dirty: true, verify: 'none' }), 'commit');
  assert.equal(step({ verify: 'none', pushed: false }), 'verify');
  assert.equal(step({ verify: 'failed', failedChecks: ['unit'] }), 'fix');
  assert.equal(step({ pushed: false }), 'push');
  assert.equal(step({ pushed: undefined }), 'push');
  assert.equal(step({ verify: 'full', pushed: false }), 'push');
  assert.equal(step({}), 'wait');
});

test('uncommitted work comes before a verify result, and a failure before a push', () => {
  assert.equal(step({ dirty: true, verify: 'full' }), 'commit');
  assert.equal(step({ dirty: true, ahead: 0 }), 'commit');
  assert.equal(step({ verify: 'failed', failedChecks: ['lint'], pushed: true }), 'fix');
  assert.equal(step({ verify: 'none', pushed: true }), 'verify');
});

test('a detached commit is verified in full before its record is written', () => {
  const detached = { branch: undefined, task: undefined, pushed: undefined };
  assert.equal(step({ ...detached, verify: 'none' }), 'verify-pr');
  assert.equal(step({ ...detached, verify: 'fast' }), 'verify-pr');
  assert.equal(step({ ...detached, verify: 'failed', dirty: true }), 'verify-pr');
  assert.equal(step({ ...detached, verify: 'failed', failedChecks: ['unit'] }), 'record');
  assert.match(
    nextStep({ ...ready, ...detached, verify: 'failed', failedChecks: ['unit'] }).next,
    /^Checks failed for this commit: unit\. That is a finding\./,
  );
  assert.equal(step({ ...detached, verify: 'full', dirty: true }), 'verify-pr');
  assert.equal(step({ ...detached, verify: 'full' }), 'record');
});

test('the step names the task, the failed checks and never a merge', () => {
  assert.match(nextStep({ ...ready, dirty: true }).next, /commit as `KC-001: <summary>`/);
  assert.match(
    nextStep({ ...ready, task: 'issue-12', dirty: true }).next,
    /commit as `Issue #12: <summary>`/,
  );
  const fix = nextStep({ ...ready, verify: 'failed', failedChecks: ['unit', 'lint'] }).next;
  assert.match(fix, /unit, lint/);
  assert.match(fix, /verify --only unit/);
  assert.match(nextStep(ready).next, /Only the owner merges/);
});

test('the facts are printed with the step, and unknown is said plainly', () => {
  assert.equal(
    renderNext({ ...ready, ahead: 1, behind: 3, verify: 'none', pushed: false }),
    `branch  room/KC-001-x
task    KC-001
tree    clean
main    1 commit ahead of origin/main, 3 behind, as of the last fetch
verify  no result for this commit on a clean tree
pushed  no, upstream differs
step    verify
next    Run \`scripts/kc verify --fast\` on this commit.
`,
  );
  const unknown = renderNext({
    ...ready,
    branch: undefined,
    task: undefined,
    ahead: undefined,
    behind: undefined,
    verify: 'failed',
    failedChecks: [],
    pushed: undefined,
  });
  assert.match(unknown, /^branch {2}detached$/m);
  assert.match(unknown, /^task {4}unknown$/m);
  assert.match(unknown, /^main {4}unknown: no `origin\/main` here$/m);
  assert.match(unknown, /^verify {2}failed for this commit: unknown$/m);
  assert.match(unknown, /^pushed {2}no upstream branch$/m);
});

test('a task id is KC-nnn or issue-N', () => {
  assert.equal(TASK_ID.exec('room/KC-122-agents')?.[0], 'KC-122');
  assert.equal(TASK_ID.exec('clients/issue-88-codex')?.[0], 'issue-88');
  assert.equal(TASK_ID.exec('room/agents'), null);
});
