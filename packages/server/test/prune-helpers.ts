/** KC-120. Shared by the tests of retention: items with a time, a log to prune, and what is left of it. */
import assert from 'node:assert/strict';

import {
  type Checkpoint,
  type Decision,
  type Goal,
  type Handoff,
  type Id,
  type Nudge,
  type Retention,
  type RetentionSettings,
  type RoomEvent,
  type Task,
  type Timestamp,
  verifyLog,
} from '@koalacode/core';

import { prune } from '../src/prune.ts';
import type { Store } from '../src/store/store.ts';
import { at, event, type Room } from './helpers.ts';

/** In seconds, as `at` counts. */
export const DAY = 86_400;

export const days = (count: number): Retention => ({ keep: 'days', days: count });
export const FOREVER: Retention = { keep: 'until-deleted' };

export const keep = (store: Store, retention: RetentionSettings): void =>
  store.write((tx) => {
    const { settings } = tx.room() ?? assert.fail('no room');
    tx.saveSettings({ ...settings, retention });
  });

/** Prunes until nothing is left to do. Returns how many transactions that took. */
export function pruneAll(store: Store, limit?: number): number {
  for (let runs = 1; runs <= 50; runs += 1) {
    if (!store.write((tx) => prune(tx, limit)).more) return runs;
  }
  return assert.fail('it never ends');
}

/** The whole log, also a long one. */
export const logOf = (store: Store): RoomEvent[] =>
  store.read((tx) => tx.events({ after: null, limit: 1_000_000 })) ?? assert.fail('no events');
export const checkpointsOf = (store: Store): Checkpoint[] => store.read((tx) => tx.checkpoints());

/** What an export holds, as `verifyLog` takes it. */
export const exported = (store: Store) => ({
  events: logOf(store),
  checkpoints: checkpointsOf(store),
  publicKey: store.read((tx) => tx.checkpointKey()),
});

/** The log and its checkpoints check out. */
export function isSound(store: Store): void {
  const log = exported(store);
  assert.deepEqual(verifyLog(log), {
    ok: true,
    value: { events: log.events.length, lastHash: store.read((tx) => tx.lastHash()) },
  });
}

/** Appends one event for each time, in seconds: `e_1`, `e_2` and so on. */
export function appendAt({ store, clock }: Room, ...times: number[]): void {
  for (const [index, seconds] of times.entries()) {
    clock.now = new Date(at(seconds));
    store.write((tx) => tx.append(event(`e_${index + 1}`)));
  }
}

// Items. Each is of ana and says `text` in every field that a member writes.

const by = (createdAt: Timestamp) =>
  ({ createdBy: 'human:m_ana', onBehalfOf: 'human:m_ana', createdAt }) as const;

export const goalAt = (seconds: number, text = 'x'): Goal => ({ ...by(at(seconds)), text });

export const decisionAt = (
  id: Id,
  seconds: number,
  { text = 'x', ...over }: Partial<Decision> = {},
): Decision => ({ id, ...by(at(seconds)), title: text, text, supersedes: null, ...over });

/** Its last change was at `seconds`. */
export const taskAt = (
  id: Id,
  seconds: number,
  { text = 'x', ...over }: Partial<Task> = {},
): Task => ({
  id,
  ...by(at(seconds)),
  ...{ title: text, text, state: 'open', assigneeId: null, globs: [], branch: null },
  updatedAt: at(seconds),
  ...over,
});

/** Open, unless `over` accepts it. */
export const handoffAt = (
  id: Id,
  seconds: number,
  over: Partial<Handoff> = {},
  text = 'x',
): Handoff => ({
  id,
  ...by(at(seconds)),
  to: { memberId: 'm_sam', client: null },
  ...{ channel: 'shared', state: 'open', draftedBy: 'agent' },
  ...{ done: text, remaining: text, openQuestions: text },
  ...{ taskId: null, branch: null, commit: null, worktree: null, leaseIds: [], acceptedAt: null },
  ...over,
});

export const nudgeAt = (
  id: Id,
  seconds: number,
  { text = 'x', ...over }: Partial<Nudge> = {},
): Nudge => ({
  id,
  ...by(at(seconds)),
  ...{ toMemberId: 'm_sam', channel: 'shared', text, readAt: null },
  ...over,
});

/** One of each kind that a prune can delete, all as old as `seconds`. */
export const addItems = (store: Store, seconds: number, text = 'x'): void =>
  store.write(({ memory }) => {
    memory.addDecision(decisionAt('d_1', seconds, { text }));
    memory.addTask(taskAt('t_1', seconds, { text }));
    memory.addHandoff(handoffAt('h_1', seconds, {}, text));
    memory.addNudge(nudgeAt('n_1', seconds, { text }));
  });

/** The ids of everything that members wrote. The goal has none. */
export const itemsOf = (store: Store): string[] =>
  store.read(({ memory }) => [
    ...(memory.goal() === null ? [] : ['goal']),
    ...[memory.decisions(), memory.tasks(), memory.handoffs(), memory.nudges()].flatMap((list) =>
      list.map(({ id }) => id),
    ),
  ]);
