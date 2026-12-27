/**
 * KC-233. Tasks, nudges and handoffs. I/O through the room client and terminal.
 * Reads arguments, server responses and answers from the member.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Handoff, redact } from '@koalacode/core';
import { cancelled, command, pages, type Room, result, success, usage, yes } from './room.ts';

export const tasks = command(
  {
    name: 'tasks',
    summary: 'List room tasks.',
    flags: {
      mine: { type: 'boolean', description: 'Assigned to you.' },
      open: { type: 'boolean', description: 'Open tasks only.' },
    },
  },
  async ({ client, memberId, flags }) => {
    const list = await pages((query) =>
      client.call('GET /v1/tasks', {
        query: {
          ...query,
          ...(flags['mine'] ? { assigneeId: memberId } : {}),
          ...(flags['open'] ? { state: 'open' } : {}),
        },
      }),
    );
    return success(
      list,
      list.items
        .map((t) => `${t.id}  ${t.state}  ${t.assigneeId ?? 'unassigned'}  ${t.title}`)
        .join('\n') || 'No matching tasks.',
    );
  },
);

async function recipient(client: Room['client'], member: string) {
  const status = await result(client.call('GET /v1/status'));
  return (
    status.members.find((m) => m.id === member)?.id ??
    status.members.find((m) => m.name === member)?.id ??
    member
  );
}

export const nudge = command(
  {
    name: 'nudge',
    summary: 'Send a private note with koala nudge <member> <text>.',
    secretArgs: true,
    maxArgs: 2,
    flags: {
      shared: { type: 'boolean', description: 'Share this note with the room.' },
      read: { type: 'boolean', description: 'Show unread notes and mark them read.' },
    },
  },
  async ({ client, flags, args }) => {
    if (flags['read']) {
      if (args.length || flags['shared']) return usage('Use `koala nudge --read` alone.');
      const list = await result(client.call('GET /v1/nudges', { query: { unread: true } }));
      const nudgeIds = list.items.map((n) => n.id);
      const text = list.items.map((n) => `${n.id}  ${n.onBehalfOf}  ${n.text}`).join('\n');
      if (nudgeIds.length)
        await result(client.call('POST /v1/nudges/read', { body: { nudgeIds } }));
      return success(
        list,
        (text || 'No unread nudges.') +
          (list.nextCursor ? '\nRun `koala nudge --read` again for more.' : ''),
      );
    }
    const [member, text] = args;
    if (!member || !text) return usage('Use `koala nudge <member> "<text>"`.');
    const toMemberId = await recipient(client, member);
    const sent = await result(
      client.call('POST /v1/nudges', {
        body: { toMemberId, text, channel: flags['shared'] ? 'shared' : 'private' },
      }),
    );
    return success(sent, `Sent ${sent.channel} nudge ${sent.id} to ${sent.toMemberId}.`);
  },
);

const show = (h: Handoff) =>
  `${h.id}  ${h.state}  ${h.onBehalfOf} → ${h.to.memberId}\nDone: ${h.done}\nRemaining: ${h.remaining}\nQuestions: ${h.openQuestions}`;
function edit(room: Room, editor: string) {
  const dir = mkdtempSync(join(tmpdir(), 'koala-handoff-'));
  try {
    const file = join(dir, 'handoff.json');
    writeFileSync(file, JSON.stringify({ done: '', remaining: '', openQuestions: '' }, null, 2), {
      mode: 0o600,
    });
    if (spawnSync(editor, [file], { env: room.env, cwd: room.cwd, stdio: 'inherit' }).status !== 0)
      return false;
    const draft: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (
      !draft ||
      typeof draft !== 'object' ||
      Object.keys(draft).length !== 3 ||
      !('done' in draft) ||
      typeof draft.done !== 'string' ||
      !('remaining' in draft) ||
      typeof draft.remaining !== 'string' ||
      !('openQuestions' in draft) ||
      typeof draft.openQuestions !== 'string'
    )
      return false;
    Object.assign(room.flags, {
      done: draft.done,
      remaining: draft.remaining,
      'open-questions': draft.openQuestions,
    });
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const handoff = command(
  {
    name: 'handoff',
    summary: 'List incoming handoffs, accept one or send to a member.',
    secretArgs: true,
    maxArgs: 1,
    flags: {
      accept: { type: 'string', description: 'Accept a handoff by id.' },
      done: { type: 'string', description: 'Completed work.' },
      remaining: { type: 'string', description: 'Work left.' },
      'open-questions': { type: 'string', description: 'Unresolved questions.' },
      yes,
    },
  },
  async (room) => {
    const {
      client,
      flags,
      args: [member],
      prompt,
      session,
    } = room;
    const accept = flags['accept'];
    if (!member || accept !== undefined) {
      if (member || Object.keys(flags).some((k) => !['accept', 'json'].includes(k)))
        return usage('List with `koala handoff` or use `koala handoff --accept <id>`.');
      if (typeof accept === 'string') {
        const accepted = await result(
          client.call('POST /v1/handoffs/{id}/accept', { id: accept, body: {} }),
        );
        return success(
          accepted,
          [
            show(accepted.handoff),
            ...accepted.leases.map((l) => `${l.id} fence ${l.fence} expires ${l.expiresAt}`),
          ].join('\n'),
        );
      }
      const list = await pages((query) =>
        client.call('GET /v1/handoffs', { query: { ...query, state: 'open', to: 'me' } }),
      );
      return success(list, list.items.map(show).join('\n\n') || 'No open handoffs.');
    }
    const editor = room.env['VISUAL'] || room.env['EDITOR'];
    if (
      room.interactive &&
      editor &&
      ['done', 'remaining', 'open-questions'].every((k) => flags[k] === undefined) &&
      !edit(room, editor)
    )
      return usage(
        'Could not read the handoff.',
        'Set EDITOR to an executable or use --done, --remaining and --open-questions.',
      );
    const done = await prompt.answer('done', 'What is done?');
    if (!done.ok) return done;
    const remaining = await prompt.answer('remaining', 'What remains?');
    if (!remaining.ok) return remaining;
    const questions = await prompt.answer('open-questions', 'Any open questions?');
    if (!questions.ok) return questions;
    const memberId = await recipient(client, member);
    const preview = JSON.stringify(
      {
        to: memberId,
        done: done.value,
        remaining: remaining.value,
        openQuestions: questions.value,
      },
      null,
      2,
    );
    const answer = await prompt.confirm(
      'yes',
      `${redact(preview)}\nShare this handoff with the room?`,
    );
    if (!answer.ok) return answer;
    if (!answer.value) return cancelled;
    const sent = await result(
      client.call('POST /v1/handoffs', {
        body: {
          to: { memberId, client: null },
          draftedBy: session?.kind === 'agent' ? 'agent' : 'member',
          confirmedByMember: true,
          done: done.value,
          remaining: remaining.value,
          openQuestions: questions.value,
        },
      }),
    );
    return success(sent, show(sent));
  },
);
