/**
 * KC-112. KC-127. POST /v1/decide: asks core about one tool call, and writes what it says (D-120).
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import {
  type DecideRequest,
  decideCall,
  type Failure,
  type LeaseTable,
  type ResponseOf,
} from '@koalacode/core';

import { record } from '../record.ts';
import { errorBody } from '../refusal.ts';
import { claimantOf, settingsOf, useApproval } from '../rules.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

type Answer = ResponseOf<'POST /v1/decide'>;

export const deny = (failure: Failure): Answer => ({
  decision: 'deny',
  error: errorBody(failure),
});

export function decide(call: Call<'POST /v1/decide'>, tx: WriteTx): Answer {
  const { actor, body, member } = call;
  const { callId, callHash, toolName, action, paths, outsideRepo, destructive } = body;
  const counting = { memberId: member.id, callId, callHash };
  const { answer, approvalsToUse, counts } = decideCall({
    call: body,
    member,
    claimant: claimantOf(tx, actor),
    settings: settingsOf(tx),
    leaseTable: leaseTableFor(tx, action),
    approvals: tx.approvals(),
    usage: { used: tx.callsToday(member.id), counted: tx.isCounted(counting) },
    now: tx.now,
  });

  if (counts) tx.countCall(counting);
  for (const approval of approvalsToUse) useApproval(tx, call, approval, callId, callHash);
  const { leases, approvalId } = answer.ok ? answer.value : { leases: [], approvalId: null };
  record(tx, call, 'tool.decided', {
    callId,
    callHash,
    toolName,
    action,
    paths,
    outsideRepo,
    destructive,
    decision: answer.ok ? 'allow' : 'deny',
    code: answer.ok ? null : answer.code,
    leaseIds: leases.map(({ id }) => id),
    approvalId,
  });
  return answer.ok ? { decision: 'allow', leases, approvalId } : deny(answer);
}

/** Only a write needs the leases, so they are not read for another call. */
const leaseTableFor = (tx: ReadTx, action: DecideRequest['action']): LeaseTable =>
  action === 'write'
    ? tx.leaseTable()
    : { leases: [], lastFence: 0, names: new Map(), now: tx.now };
