/**
 * KC-114. KC-119. GET /v1/status: what a member sees of the room (D-114).
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import {
  type Approval,
  capsResetAt,
  checkDecider,
  type Member,
  type MemberSummary,
  type ResponseOf,
} from '@koalacode/core';

import { need } from '../refusal.ts';
import { currentApprovals, currentLeases, openHandoffs } from '../rules.ts';
import type { ReadTx } from '../store/store.ts';
import type { Call } from './route.ts';

const summaryOf = ({ id, name, role }: Member): MemberSummary => ({ id, name, role });

export function readStatus(
  { member }: Call<'GET /v1/status'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/status'> {
  const room = tx.room();
  if (room === null) throw new Error('the room is gone');
  const { roomName, approvalPolicy, failMode, retention } = room.settings;
  const members = tx.members();
  // An agent session sees what its person can decide.
  const decider = { principal: `human:${member.id}`, role: member.role } as const;
  const concernsMember = (approval: Approval): boolean =>
    approval.onBehalfOf === decider.principal ||
    checkDecider(approvalPolicy, approval, decider, 'approved', members).ok;

  return {
    room: { id: room.id, name: roomName },
    me: summaryOf(member),
    members: members.filter(({ state }) => state === 'active').map(summaryOf),
    leases: currentLeases(tx),
    approvals: currentApprovals(tx)
      .filter(({ state }) => state === 'pending')
      .filter(concernsMember),
    unreadNudges: tx.memory
      .nudges()
      .filter(({ toMemberId, readAt }) => toMemberId === member.id && readAt === null).length,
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
