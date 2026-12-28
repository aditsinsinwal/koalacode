/**
 * KC-119. KC-121. The goal, decisions, tasks, handoffs and nudges inside a transaction (D-115).
 *
 * Reads and writes: the store's file, through a `Connection`. It gives out private items too, so the
 * caller has to filter them.
 */
import type { Decision, Goal, Handoff, Id, Nudge, Task, Timestamp } from '@koalacode/core';

import type { Connection } from './connection.ts';

const AUTHORSHIP = 'created_by as createdBy, on_behalf_of as onBehalfOf, created_at as createdAt';

interface TaskRow extends Omit<Task, 'globs'> {
  globs: string;
}
const TASKS = `
  select id, ${AUTHORSHIP}, title, text, state, assignee_id as assigneeId, globs, branch,
    updated_at as updatedAt
  from tasks`;

const taskFrom = (row: TaskRow): Task => ({ ...row, globs: JSON.parse(row.globs) as string[] });

interface HandoffRow extends Omit<Handoff, 'to' | 'leaseIds'> {
  toMemberId: Id;
  toClient: Handoff['to']['client'];
  leaseIds: string;
}
const HANDOFFS = `
  select id, ${AUTHORSHIP}, to_member_id as toMemberId, to_client as toClient, channel, state,
    drafted_by as draftedBy, done, remaining, open_questions as openQuestions, task_id as taskId,
    branch, commit_hash as "commit", worktree, lease_ids as leaseIds, accepted_at as acceptedAt
  from handoffs order by seq desc`;

const handoffFrom = ({ toMemberId, toClient, leaseIds, ...rest }: HandoffRow): Handoff => ({
  ...rest,
  to: { memberId: toMemberId, client: toClient },
  leaseIds: JSON.parse(leaseIds) as Id[],
});

const DELETED = {
  title: 'Deleted decision',
  text: 'It replaced an earlier decision. Its text was deleted when its author was forgotten.',
};

/** Every list is newest first. */
export class MemoryReads {
  protected readonly db: Connection;

  constructor(db: Connection) {
    this.db = db;
  }

  goal(): Goal | null {
    return this.db.get<Goal>(`select ${AUTHORSHIP}, text from goal`) ?? null;
  }

  decisions(): Decision[] {
    return this.db.all<Decision>(
      `select id, ${AUTHORSHIP}, title, text, supersedes from decisions order by seq desc`,
    );
  }

  tasks(): Task[] {
    return this.db.all<TaskRow>(`${TASKS} order by seq desc`).map(taskFrom);
  }

  task(id: Id): Task | null {
    const row = this.db.get<TaskRow>(`${TASKS} where id = ?`, id);
    return row === undefined ? null : taskFrom(row);
  }

  handoffs(): Handoff[] {
    return this.db.all<HandoffRow>(HANDOFFS).map(handoffFrom);
  }

  nudges(): Nudge[] {
    return this.db.all<Nudge>(
      `select id, ${AUTHORSHIP}, to_member_id as toMemberId, channel, text, read_at as readAt
       from nudges order by seq desc`,
    );
  }
}

export class MemoryWrites extends MemoryReads {
  /**
   * All that a member wrote, whoever it was for. Returns how many items went. A decision that replaced
   * someone else's leaves its place without its text, or the old one would count again (D-130, 2).
   */
  deleteAllBy(memberId: Id): number {
    const replacing = this.db.all<{ seq: number } & Omit<Decision, 'title' | 'text'>>(
      `select seq, id, ${AUTHORSHIP}, supersedes from decisions
       where member_id = ? and supersedes in (select id from decisions where member_id <> ?)`,
      ...[memberId, memberId],
    );
    const count = this.#deleteRowsBy(memberId);
    for (const { seq, id, createdBy, onBehalfOf, createdAt, supersedes } of replacing) {
      this.db.runOne(
        `insert into decisions
           (seq, id, created_by, on_behalf_of, created_at, title, text, supersedes)
         values (?, ?, ?, ?, ?, ?, ?, ?)`,
        ...[seq, id, createdBy, onBehalfOf, createdAt, DELETED.title, DELETED.text, supersedes],
      );
    }
    return count;
  }

  #deleteRowsBy(memberId: Id): number {
    return ['goal', 'decisions', 'tasks', 'handoffs', 'nudges']
      .map((table) => this.db.run(`delete from ${table} where member_id = ?`, memberId))
      .reduce((sum, count) => sum + count, 0);
  }

  /** Replaces the one before it. */
  saveGoal({ createdBy, onBehalfOf, createdAt, text }: Goal): void {
    this.db.runOne(
      `insert into goal (only_row, created_by, on_behalf_of, created_at, text)
       values (1, ?, ?, ?, ?)
       on conflict (only_row) do update set created_by = excluded.created_by,
         on_behalf_of = excluded.on_behalf_of, created_at = excluded.created_at,
         text = excluded.text`,
      ...[createdBy, onBehalfOf, createdAt, text],
    );
  }

  addDecision(decision: Decision): void {
    const { id, createdBy, onBehalfOf, createdAt, title, text, supersedes } = decision;
    this.db.runOne(
      `insert into decisions (id, created_by, on_behalf_of, created_at, title, text, supersedes)
       values (?, ?, ?, ?, ?, ?, ?)`,
      ...[id, createdBy, onBehalfOf, createdAt, title, text, supersedes],
    );
  }

  addTask(task: Task): void {
    const { id, createdBy, onBehalfOf, createdAt, title, text, state } = task;
    const { assigneeId, globs, branch, updatedAt } = task;
    this.db.runOne(
      `insert into tasks
         (id, created_by, on_behalf_of, created_at, title, text, state, assignee_id, globs, branch,
          updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...[id, createdBy, onBehalfOf, createdAt, title, text, state],
      ...[assigneeId, JSON.stringify(globs), branch, updatedAt],
    );
  }

  /** Who made it, and when, stays. */
  saveTask({ id, title, text, state, assigneeId, globs, branch, updatedAt }: Task): void {
    this.db.runOne(
      `update tasks set title = ?, text = ?, state = ?, assignee_id = ?, globs = ?, branch = ?,
         updated_at = ?
       where id = ?`,
      ...[title, text, state, assigneeId, JSON.stringify(globs), branch, updatedAt, id],
    );
  }

  addHandoff(handoff: Handoff): void {
    const { id, createdBy, onBehalfOf, createdAt, to, channel, state, draftedBy } = handoff;
    const { done, remaining, openQuestions, taskId, branch, commit, worktree } = handoff;
    this.db.runOne(
      `insert into handoffs
         (id, created_by, on_behalf_of, created_at, to_member_id, to_client, channel, state,
          drafted_by, done, remaining, open_questions, task_id, branch, commit_hash, worktree,
          lease_ids, accepted_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...[id, createdBy, onBehalfOf, createdAt, to.memberId, to.client, channel, state, draftedBy],
      ...[done, remaining, openQuestions, taskId, branch, commit, worktree],
      ...[JSON.stringify(handoff.leaseIds), handoff.acceptedAt],
    );
  }

  /** Works once. */
  acceptHandoff(id: Id, at: Timestamp): void {
    this.db.runOne("update handoffs set state = 'accepted', accepted_at = ? where id = ?", at, id);
  }

  addNudge(nudge: Nudge): void {
    const { id, createdBy, onBehalfOf, createdAt, toMemberId, channel, text, readAt } = nudge;
    this.db.runOne(
      `insert into nudges
         (id, created_by, on_behalf_of, created_at, to_member_id, channel, text, read_at)
       values (?, ?, ?, ?, ?, ?, ?, ?)`,
      ...[id, createdBy, onBehalfOf, createdAt, toMemberId, channel, text, readAt],
    );
  }

  /** Works once. */
  readNudge(id: Id, at: Timestamp): void {
    this.db.runOne('update nudges set read_at = ? where id = ?', at, id);
  }
}
