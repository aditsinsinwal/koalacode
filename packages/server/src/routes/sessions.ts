/**
 * KC-114. KC-119. KC-147. Sessions and sub-agents: starting, resuming and ending them (D-114).
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import { endSessionLeases, type KnownSession, type ResponseOf } from '@koalacode/core';

import { memberSalt } from '../access.ts';
import { record } from '../record.ts';
import { need, refuseInput } from '../refusal.ts';
import {
  actorOf,
  agentOf,
  asSession,
  endSession,
  leaseFacts,
  openHandoffs,
  settingsOf,
} from '../rules.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

export function startSession(
  { member, body, context }: Call<'POST /v1/sessions'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/sessions'> {
  const { sessionId, client, model, channel } = body;
  const { id: memberId, name, role } = member;
  const session: KnownSession = { sessionId, client, memberId, ended: false };
  const known = tx.session(sessionId);
  const resumed = known !== null;
  if (resumed) {
    // Before the client, which would tell that someone else's session exists.
    actorOf(tx, { memberId, sessionId, subagentId: null }, { allowEnded: true });
    if (known.client !== client) refuseInput('client', 'not-allowed');
    tx.resumeSession(sessionId, channel ?? null);
  } else tx.addSession(session, channel);
  const by = asSession(tx, session, context, model);
  record(tx, by, 'session.started', { sessionId, client, resumed });

  const roomSalt = tx.key('hash_salt');
  if (roomSalt === null) throw new Error('the room has no salt');
  return {
    principal: agentOf(session),
    resumed,
    me: { id: memberId, name, role },
    failMode: settingsOf(tx).failMode,
    hashSalt: memberSalt(roomSalt, memberId),
    handoffs: openHandoffs(tx, memberId).filter(({ to }) => (to.client ?? client) === client),
  };
}

export function startSubagent(
  call: Call<'POST /v1/sessions/{id}/subagents'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/sessions/{id}/subagents'> {
  const { subagentId, parentSubagentId } = call.body;
  const { session, by } = sessionInPath(call, tx);
  const { sessionId, memberId, client } = session;
  const isNew = tx.subagentChain(subagentId).length === 0;
  if (isNew) {
    if (parentSubagentId !== null) {
      actorOf(tx, { memberId, sessionId, subagentId: parentSubagentId });
    }
    tx.addSubagent({ subagentId, sessionId, parentSubagentId });
  }
  // Refuses an ended session, an id of another session, and a ninth level. That undoes the change.
  actorOf(tx, { memberId, sessionId, subagentId });
  if (isNew) record(tx, by, 'subagent.started', { sessionId, subagentId, parentSubagentId });
  return { principal: `subagent:${client}:${subagentId}` };
}

export function endOwnSession(
  call: Call<'POST /v1/sessions/{id}/end'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/sessions/{id}/end'> {
  const { session, by } = sessionInPath(call, tx);
  if (session.ended) return { leases: [] };
  const table = tx.leaseTable();
  const change = need(endSessionLeases(table, agentOf(session), call.body.leases));
  tx.applyLeases(change);
  for (const lease of table.leases.filter(({ id }) => change.ended.includes(id))) {
    record(tx, by, 'lease.released', leaseFacts(lease));
  }
  const kept = change.changed.toSorted((a, b) => a.fence - b.fence);
  for (const lease of kept) {
    record(tx, by, 'lease.pending', { ...leaseFacts(lease), reservedFor: session.memberId });
  }
  endSession(tx, by, session.sessionId);
  return { leases: kept };
}

/** Refuses a session of someone else, and a request from another session (D-114, 4). */
function sessionInPath(
  { id, actor, context }: Call<'POST /v1/sessions/{id}/subagents' | 'POST /v1/sessions/{id}/end'>,
  tx: ReadTx,
): { session: KnownSession; by: ReturnType<typeof asSession> } {
  actorOf(tx, { memberId: actor.memberId, sessionId: id, subagentId: null }, { allowEnded: true });
  if (actor.sessionId !== null && actor.sessionId !== id) {
    refuseInput('Koala-Session', 'not-allowed');
  }
  const session = tx.session(id);
  if (session === null) throw new Error('the session is gone');
  // A person has no model.
  const model = actor.sessionId === null ? 'unknown' : context.model;
  return { session, by: asSession(tx, session, context, model) };
}
