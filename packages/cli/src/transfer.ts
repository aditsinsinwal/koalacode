/**
 * KC-233. Send notes and transfer work.
 *
 * Purity: I/O through the room client.
 * Reads: command arguments, flags, session and room responses.
 */
import type { Command } from './cli.ts';
import { type Client, clientFailure } from './client/index.ts';
import { everyday } from './everyday.ts';

async function recipient(client: Client, target: string) {
  const status = await client.call('GET /v1/status');
  if (!status.ok) return status;
  const matches = status.value.members.filter(({ id, name }) => id === target || name === target);
  return matches.length === 1 ? matches[0] : undefined;
}

export const transferCommands: Command[] = [
  everyday(
    'nudge',
    'Send a private note with nudge <member> <text> or read notes with nudge list. Use a unique name or id from koala status.',
    2,
    async (client, { args: [target, text] }) => {
      if (target === 'list' && text === undefined) return client.call('GET /v1/nudges');
      if (!target || !text) return;
      const member = await recipient(client, target);
      if (!member || 'error' in member) return member;
      return client.call('POST /v1/nudges', { body: { toMemberId: member.id, text } });
    },
  ),
  everyday(
    'handoff',
    'Use handoff list, handoff accept <id>, or handoff send <member> --done <text> --remaining <text> --questions <text> --confirm. Choose a unique name or id from koala status. Only a person in their own terminal can send one.',
    2,
    async (client, { args: [action, target], flags, session }) => {
      if (!action || action === 'list') {
        if (target !== undefined) return;
        return client.call('GET /v1/handoffs');
      }
      // The member must have read the handoff. An agent cannot confirm that for them (brief §3).
      if (action === 'send' && session?.kind === 'agent') {
        return clientFailure({ code: 'roleDenied', params: { reason: 'person-only' } });
      }
      if (!target) return;
      if (action === 'accept')
        return client.call('POST /v1/handoffs/{id}/accept', { id: target, body: {} });
      if (action !== 'send' || !flags['confirm']) return;
      const { done, remaining, questions, branch, commit, worktree, leases, task } = flags;
      if (
        typeof done !== 'string' ||
        typeof remaining !== 'string' ||
        typeof questions !== 'string'
      )
        return;
      const toClient = flags['client'] ?? null;
      if (toClient !== null && toClient !== 'claude-code' && toClient !== 'codex') return;
      const member = await recipient(client, target);
      if (!member || 'error' in member) return member;
      return client.call('POST /v1/handoffs', {
        body: {
          to: { memberId: member.id, client: toClient },
          draftedBy: 'member',
          confirmedByMember: true,
          done,
          remaining,
          openQuestions: questions,
          ...(typeof task === 'string' && { taskId: task }),
          ...(typeof branch === 'string' && { branch }),
          ...(typeof commit === 'string' && { commit }),
          ...(typeof worktree === 'string' && { worktree }),
          ...(typeof leases === 'string' && { leaseIds: leases.split(',') }),
        },
      });
    },
    {
      done: { type: 'string', description: 'What is complete.' },
      remaining: { type: 'string', description: 'What is left.' },
      questions: { type: 'string', description: 'Open questions.' },
      confirm: {
        type: 'boolean',
        description: 'The member read this exact handoff and agreed to share it.',
      },
      client: { type: 'string', description: 'Recipient client, claude-code or codex.' },
      task: { type: 'string', description: 'Task id.' },
      branch: { type: 'string', description: 'Branch name.' },
      commit: { type: 'string', description: 'Commit hash.' },
      worktree: { type: 'string', description: 'Worktree folder name only.' },
      leases: { type: 'string', description: 'Comma-separated lease ids to pass on.' },
    },
  ),
];
