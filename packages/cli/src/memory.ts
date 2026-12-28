/**
 * KC-233. Commands for project memory.
 * Purity: I/O through the room client.
 * Reads: command arguments, flags and room responses.
 */
import { TASK_STATES } from '@koalacode/core';
import type { Command, Flag } from './cli.ts';
import { everyday } from './everyday.ts';

const cursor: Flag = { type: 'string', description: 'List the next page using nextCursor.' };

export const memoryCommands: Command[] = [
  everyday('brief', 'Read the room brief.', 0, (client) => client.call('GET /v1/brief')),
  everyday('goal', 'Read the goal or run koala goal set <text>.', 2, async (client, { args }) => {
    if (!args.length) return client.call('GET /v1/goal');
    const [action, text] = args;
    if (action !== 'set' || text === undefined) return;
    return client.call('PUT /v1/goal', { body: { text } });
  }),
  everyday(
    'decisions',
    'Run koala decisions [list] or koala decisions add <title> <text>.',
    3,
    async (client, { args, flags }) => {
      const [action = 'list', title, text] = args;
      const page = flags['cursor'];
      if (action === 'list' && title === undefined) {
        return client.call('GET /v1/decisions', {
          query: typeof page === 'string' ? { cursor: page } : {},
        });
      }
      if (action !== 'add' || title === undefined || text === undefined || page !== undefined)
        return;
      return client.call('POST /v1/decisions', { body: { title, text } });
    },
    { cursor },
  ),
  everyday(
    'tasks',
    'Run koala tasks [list], koala tasks add <title> or koala tasks update <id> with at least one change.',
    2,
    async (client, { args, flags }) => {
      const [action = 'list', target] = args;
      const { cursor: page, title, text, glob, state } = flags;
      const details = {
        ...(typeof text === 'string' && { text }),
        ...(typeof glob === 'string' && { globs: [glob] }),
      };
      if (
        action === 'list' &&
        target === undefined &&
        !Object.keys(details).length &&
        title === undefined &&
        state === undefined
      ) {
        return client.call('GET /v1/tasks', {
          query: typeof page === 'string' ? { cursor: page } : {},
        });
      }
      if (target === undefined || page !== undefined) return;
      if (action === 'add' && title === undefined && state === undefined) {
        return client.call('POST /v1/tasks', { body: { title: target, ...details } });
      }
      const next = TASK_STATES.find((value) => value === state);
      const body = {
        ...details,
        ...(typeof title === 'string' && { title }),
        ...(next && { state: next }),
      };
      if (action !== 'update' || next !== state || !Object.keys(body).length) return;
      return client.call('PATCH /v1/tasks/{id}', { id: target, body });
    },
    {
      cursor,
      title: { type: 'string', description: 'Rename a task on update.' },
      text: { type: 'string', description: 'Set the task description.' },
      glob: { type: 'string', description: 'Set the task paths to this one glob.' },
      state: { type: 'string', description: `Update the task state to ${TASK_STATES.join(', ')}.` },
    },
  ),
];
