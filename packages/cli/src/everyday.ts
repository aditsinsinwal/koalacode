/**
 * KC-233. Room status, leases and approvals.
 * I/O through the room client. Reads command arguments and server responses.
 */
import type { Approval, Lease } from '@koalacode/core';
import { exportRoom, members, settings } from './management.ts';
import { handoff, nudge, tasks } from './memory.ts';
import { command, pages, result, success, usage } from './room.ts';

const leaseLine = (l: Lease) =>
  `${l.id}  ${l.globs.join(', ')}  ${l.state}  ${l.holder}${l.reservedFor ? ` → ${l.reservedFor}` : ''}  fence ${l.fence}  expires ${l.expiresAt}`;
const approvalLine = (a: Approval) =>
  `${a.id}  ${a.requestedBy}  ${JSON.stringify(a.subject)}  expires ${a.expiresAt}`;

const status = command(
  { name: 'status', summary: 'Show the room, leases, pending approvals and inbox.' },
  async ({ client }) => {
    const s = await result(client.call('GET /v1/status'));
    const name = (id: string) => s.members.find((m) => m.id === id)?.name ?? id;
    return success(
      s,
      [
        `${s.room.name} — ${s.me.name} (${s.me.role})`,
        `Leases (${s.leases.length})`,
        ...s.leases.map((l) => `  ${name(l.reservedFor ?? l.memberId)}  ${leaseLine(l)}`),
        `Pending approvals (${s.approvals.length})`,
        ...s.approvals.map((a) => `  ${approvalLine(a)}`),
        `Unread nudges: ${s.unreadNudges}  Open handoffs: ${s.openHandoffs}`,
      ].join('\n'),
    );
  },
);

const claim = command(
  {
    name: 'claim',
    summary: 'Claim one or more quoted globs.',
    maxArgs: Infinity,
    flags: {
      'reason-free': { type: 'boolean', description: 'Claim without a reason (the default).' },
    },
  },
  async ({ client, args }) => {
    if (!args.length) return usage('Give at least one glob.');
    const lease = await result(client.call('POST /v1/leases', { body: { globs: args } }));
    return success(lease, leaseLine(lease));
  },
);

const release = command(
  {
    name: 'release',
    summary: 'Release leases by id or use --all.',
    maxArgs: Infinity,
    flags: { all: { type: 'boolean', description: 'Release all your leases.' } },
  },
  async ({ client, flags, args, memberId }) => {
    if (Boolean(flags['all']) === Boolean(args.length)) return usage('Give lease ids or --all.');
    const released = flags['all']
      ? (await result(client.call('GET /v1/leases'))).items
          .filter((l) => (l.reservedFor ?? l.memberId) === memberId)
          .map((l) => l.id)
      : [...new Set(args)];
    for (const id of released) await result(client.call('DELETE /v1/leases/{id}', { id }));
    return success(
      { released },
      released.length ? `Released ${released.join(', ')}` : 'No leases to release.',
    );
  },
);

function approval(name: 'approve' | 'deny') {
  return command(
    { name, summary: `List pending approvals or ${name} one by id.`, peopleOnly: true, maxArgs: 1 },
    async ({ client, args: [id] }) => {
      if (id === undefined) {
        const status = await result(client.call('GET /v1/status'));
        const relevant = new Set(status.approvals.map((a) => a.id));
        const pending = await pages((query) =>
          client.call('GET /v1/approvals', { query: { ...query, state: 'pending' } }),
        );
        const items = pending.items.filter((a) => relevant.has(a.id));
        return success(
          { items, nextCursor: null },
          [
            items.length ? items.map(approvalLine).join('\n') : 'No pending approvals.',
            'Run `koala approve <approval-id>` or `koala deny <approval-id>`.',
          ].join('\n'),
        );
      }
      const decided = await result(
        client.call('POST /v1/approvals/{id}/decision', {
          id,
          body: { decision: name === 'approve' ? 'approved' : 'denied' },
        }),
      );
      return success(decided, `${decided.id} ${decided.state}`);
    },
  );
}

export const everyday = [
  status,
  claim,
  release,
  approval('approve'),
  approval('deny'),
  members,
  settings,
  nudge,
  handoff,
  tasks,
  exportRoom,
];
