/**
 * KC-119. The goal, decisions and tasks (D-115).
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import {
  claimTask,
  type Decision,
  type Goal,
  LIMITS,
  type ResponseOf,
  type Task,
} from '@koalacode/core';

import { newId } from '../access.ts';
import { record } from '../record.ts';
import { need, refuseItem } from '../refusal.ts';
import { authorship, memberOf, pageOf, storedText } from '../rules.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

export const readGoal = (_call: Call<'GET /v1/goal'>, tx: ReadTx): ResponseOf<'GET /v1/goal'> => ({
  goal: tx.memory.goal(),
});

export function setGoal(call: Call<'PUT /v1/goal'>, tx: WriteTx): ResponseOf<'PUT /v1/goal'> {
  const text = storedText(call.body.text, LIMITS.goalText);
  const goal: Goal = { ...authorship(call, tx), text };
  tx.memory.saveGoal(goal);
  record(tx, call, 'goal.set', { characters: Array.from(text).length });
  return { goal };
}

export const readDecisions = (
  { query }: Call<'GET /v1/decisions'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/decisions'> => pageOf(tx.memory.decisions(), query);

export function addDecision(
  call: Call<'POST /v1/decisions'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/decisions'> {
  const { title, text, supersedes = null } = call.body;
  if (supersedes !== null && !tx.memory.decisions().some(({ id }) => id === supersedes)) {
    refuseItem();
  }
  const decision: Decision = {
    id: newId('d'),
    ...authorship(call, tx),
    title: storedText(title, LIMITS.title),
    text: storedText(text, LIMITS.itemText),
    supersedes,
  };
  tx.memory.addDecision(decision);
  record(tx, call, 'decision.recorded', { decisionId: decision.id, supersedes });
  return decision;
}

export function readTasks(
  { query }: Call<'GET /v1/tasks'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/tasks'> {
  const { state, assigneeId } = query;
  // As it was stored, so a name with a secret in it is found too.
  const branch = query.branch === undefined ? undefined : storedText(query.branch, LIMITS.branch);
  return pageOf(
    tx.memory.tasks(),
    query,
    (task) =>
      (state === undefined || task.state === state) &&
      (assigneeId === undefined || task.assigneeId === assigneeId) &&
      (branch === undefined || task.branch === branch),
  );
}

export const readTask = (
  { id }: Call<'GET /v1/tasks/{id}'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/tasks/{id}'> => tx.memory.task(id) ?? refuseItem();

export function addTask(call: Call<'POST /v1/tasks'>, tx: WriteTx): ResponseOf<'POST /v1/tasks'> {
  const { title, text = '', globs = [], assigneeId = null } = call.body;
  if (assigneeId !== null) memberOf(tx, assigneeId);
  const task: Task = {
    id: newId('t'),
    ...authorship(call, tx),
    title: storedText(title, LIMITS.title),
    text: storedText(text, LIMITS.itemText),
    state: 'open',
    assigneeId,
    globs,
    branch: null,
    updatedAt: tx.now,
  };
  tx.memory.addTask(task);
  record(tx, call, 'task.created', { taskId: task.id, assigneeId });
  return task;
}

/** What a request can change. */
const FIELDS = ['title', 'text', 'state', 'assigneeId', 'globs', 'branch'] as const;

export function changeTask(
  call: Call<'PATCH /v1/tasks/{id}'>,
  tx: WriteTx,
): ResponseOf<'PATCH /v1/tasks/{id}'> {
  const task = tx.memory.task(call.id) ?? refuseItem();
  const { expectedAssigneeId = null, ...sent } = call.body;
  const { title, text, branch, assigneeId } = sent;
  if (assigneeId !== undefined) {
    const { names } = tx.leaseTable();
    need(claimTask(task, { assigneeId, expectedAssigneeId }, names));
    if (assigneeId !== null) memberOf(tx, assigneeId);
  }
  const next: Task = { ...task, ...sent, updatedAt: tx.now };
  if (title !== undefined) next.title = storedText(title, LIMITS.title);
  if (text !== undefined) next.text = storedText(text, LIMITS.itemText);
  if (typeof branch === 'string') next.branch = storedText(branch, LIMITS.branch);
  const changed = FIELDS.filter(
    (name) => JSON.stringify(next[name]) !== JSON.stringify(task[name]),
  );
  if (changed.length === 0) return task;
  tx.memory.saveTask(next);
  record(tx, call, 'task.changed', { taskId: task.id, changed, assigneeId: next.assigneeId });
  return next;
}
