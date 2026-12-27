/**
 * KC-111. KC-112. KC-113. KC-114. The handler of every endpoint. A new endpoint is one more line here.
 *
 * Reads and writes: nothing itself.
 */
import type { SetupCode } from '../access.ts';
import { decideApproval, readApproval, readApprovals, requestApproval } from './approvals.ts';
import { decide, deny } from './decide.ts';
import { readEvents, reportEvents } from './events.ts';
import { health } from './health.ts';
import { join } from './join.ts';
import { breakLease, claimLease, readLeases, releaseLease } from './leases.ts';
import { addMember, inviteMember, revokeMember } from './members.ts';
import { createRoom } from './room.ts';
import type { Routes } from './route.ts';
import { endOwnSession, startSession, startSubagent } from './sessions.ts';
import { readStatus } from './status.ts';

export const routesWith = (setup: SetupCode): Routes => ({
  'GET /v1/health': { read: health },
  'POST /v1/room': { write: createRoom(setup), stored: () => setup.spend() },
  'POST /v1/join': { write: join },
  'POST /v1/members': { write: addMember },
  'POST /v1/members/{id}/invites': { write: inviteMember },
  'POST /v1/members/{id}/revoke': { write: revokeMember },
  'GET /v1/status': { read: readStatus },
  'POST /v1/sessions': { write: startSession, ignoreSession: true },
  'POST /v1/sessions/{id}/subagents': { write: startSubagent },
  'POST /v1/sessions/{id}/end': { write: endOwnSession, allowEnded: true },
  'POST /v1/decide': { write: decide, unresolved: deny },
  'POST /v1/events': { write: reportEvents, allowEnded: true },
  'GET /v1/events': { read: readEvents },
  'GET /v1/leases': { read: readLeases },
  'POST /v1/leases': { write: claimLease },
  'DELETE /v1/leases/{id}': { write: releaseLease },
  'POST /v1/leases/{id}/break': { write: breakLease },
  'GET /v1/approvals': { read: readApprovals },
  'GET /v1/approvals/{id}': { read: readApproval },
  'POST /v1/approvals': { write: requestApproval },
  'POST /v1/approvals/{id}/decision': { write: decideApproval },
});
