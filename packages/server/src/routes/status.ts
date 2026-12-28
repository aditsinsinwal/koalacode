/**
 * KC-114. KC-119. KC-125. GET /v1/status: what a member sees of the room (D-114).
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import { capsResetAt, type ResponseOf } from '@koalacode/core';

import { need } from '../refusal.ts';
import {
  concernsMember,
  currentApprovals,
  currentLeases,
  openHandoffs,
  summaryOf,
  unreadNudges,
} from '../rules.ts';
import type { ReadTx } from '../store/store.ts';
import type { Call } from './route.ts';

export function readStatus(
  { member }: Call<'GET /v1/status'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/status'> {
  const room = tx.room();
  if (room === null) throw new Error('the room is gone');
  const { roomName, failMode, retention } = room.settings;
  const members = tx.members();

  return {
    room: { id: room.id, name: roomName },
    me: summaryOf(member),
    members: members.filter(({ state }) => state === 'active').map(summaryOf),
    leases: currentLeases(tx),
    approvals: currentApprovals(tx)
      .filter(({ state }) => state === 'pending')
      .filter(concernsMember(tx, member)),
    unreadNudges: unreadNudges(tx, member.id).length,
    openHandoffs: openHandoffs(tx, member.id).length,
    usage: {
      caps: member.caps,
      toolCallsToday: tx.callsToday(member.id),
      approvalsToday: tx.approvalsToday(member.id),
      resetsAt: need(capsResetAt(tx.now)),
    },
    failMode,
    retention,
  };
}
