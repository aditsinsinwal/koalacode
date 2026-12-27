/**
 * KC-111. The handler of every endpoint. A new endpoint is one more line here.
 *
 * Reads and writes: nothing itself.
 */
import type { SetupCode } from '../access.ts';
import { health } from './health.ts';
import { join } from './join.ts';
import { addMember, inviteMember, revokeMember } from './members.ts';
import { createRoom } from './room.ts';
import type { Routes } from './route.ts';

export const routesWith = (setup: SetupCode): Routes => ({
  'GET /v1/health': { read: health },
  'POST /v1/room': { write: createRoom(setup), stored: () => setup.spend() },
  'POST /v1/join': { write: join },
  'POST /v1/members': { write: addMember },
  'POST /v1/members/{id}/invites': { write: inviteMember },
  'POST /v1/members/{id}/revoke': { write: revokeMember },
});
