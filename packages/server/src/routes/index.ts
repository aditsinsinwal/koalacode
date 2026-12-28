/**
 * KC-111. KC-112. KC-113. KC-114. KC-119. KC-121. KC-125. KC-126. KC-130. The handler of every endpoint. A new endpoint is one more line here.
 *
 * Reads and writes: nothing itself.
 */
import type { SetupCode } from '../access.ts';
import type { Sessions } from '../dashboard/sessions.ts';
import { decideApproval, readApproval, readApprovals, requestApproval } from './approvals.ts';
import { readBrief } from './brief.ts';
import { makeLink } from './dashboard.ts';
import { decide, deny } from './decide.ts';
import { readEvents, reportEvents } from './events.ts';
import { exportRoom } from './export.ts';
import {
  acceptHandoff,
  markNudgesRead,
  readHandoffs,
  readNudges,
  sendHandoff,
  sendNudge,
} from './handoffs.ts';
import { health } from './health.ts';
import { join } from './join.ts';
import { breakLease, claimLease, readLeases, releaseLease } from './leases.ts';
import {
  addMember,
  changeMember,
  forgetMember,
  inviteMember,
  readMembers,
  revokeMember,
} from './members.ts';
import {
  addDecision,
  addTask,
  changeTask,
  readDecisions,
  readGoal,
  readTask,
  readTasks,
  setGoal,
} from './memory.ts';
import { createRoom } from './room.ts';
import type { Routes } from './route.ts';
import { endOwnSession, startSession, startSubagent } from './sessions.ts';
import { changeSettings, readSettings } from './settings.ts';
import { readStatus } from './status.ts';

export const routesWith = (setup: SetupCode, sessions: Sessions, emptyLog: () => void): Routes => ({
  'GET /v1/health': { read: health },
  'POST /v1/room': { write: createRoom(setup), stored: () => setup.spend() },
  'POST /v1/join': { write: join },
  'POST /v1/dashboard/links': { write: makeLink(sessions) },
  'GET /v1/members': { read: readMembers },
  'POST /v1/members': { write: addMember },
  'PATCH /v1/members/{id}': { write: changeMember },
  'POST /v1/members/{id}/invites': { write: inviteMember },
  'POST /v1/members/{id}/revoke': { write: revokeMember },
  'POST /v1/members/{id}/forget': { write: forgetMember, stored: emptyLog },
  'GET /v1/export': { read: exportRoom },
  'GET /v1/settings': { read: readSettings },
  'PATCH /v1/settings': { write: changeSettings },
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
  'GET /v1/brief': { read: readBrief },
  'GET /v1/goal': { read: readGoal },
  'PUT /v1/goal': { write: setGoal },
  'GET /v1/decisions': { read: readDecisions },
  'POST /v1/decisions': { write: addDecision },
  'GET /v1/tasks': { read: readTasks },
  'GET /v1/tasks/{id}': { read: readTask },
  'POST /v1/tasks': { write: addTask },
  'PATCH /v1/tasks/{id}': { write: changeTask },
  'GET /v1/handoffs': { read: readHandoffs },
  'POST /v1/handoffs': { write: sendHandoff },
  'POST /v1/handoffs/{id}/accept': { write: acceptHandoff },
  'GET /v1/nudges': { read: readNudges },
  'POST /v1/nudges': { write: sendNudge },
  'POST /v1/nudges/read': { write: markNudgesRead },
});
