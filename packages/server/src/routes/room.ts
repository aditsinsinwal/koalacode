/**
 * KC-111. KC-126. POST /v1/room.
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import type { Member, ResponseOf } from '@koalacode/core';

import { issueToken, newId, newSalt, type SetupCode } from '../access.ts';
import { person, record } from '../record.ts';
import { refuseInput, refuseToken } from '../refusal.ts';
import { storedRoomName } from '../rules.ts';
import type { WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

export const createRoom =
  (setup: SetupCode) =>
  ({ body, context, isLocal }: Call<'POST /v1/room'>, tx: WriteTx): ResponseOf<'POST /v1/room'> => {
    if (!isLocal) refuseToken('setup-invalid');
    if (tx.room() !== null) refuseInput(null, 'room-exists');
    if (!setup.matches(body.setupCode)) refuseToken('setup-invalid');

    const { ownerName: name } = body;
    const settings = { ...body.settings, roomName: storedRoomName(body.settings.roomName) };
    const room = { id: newId('r'), settings };
    const owner: Member = {
      id: newId('m'),
      name,
      role: 'owner',
      state: 'active',
      caps: { toolCallsPerDay: null, approvalsPerDay: null },
      joinedAt: tx.now,
    };
    tx.createRoom(room);
    tx.addKey('hash_salt', newSalt());
    tx.addMember(owner);
    const token = issueToken(tx, owner.id);
    const by = { actor: person(owner.id), context };
    record(tx, by, 'room.created', { roomId: room.id });
    record(tx, by, 'member.joined', { memberId: owner.id, role: owner.role });
    return {
      room: { id: room.id, name: settings.roomName },
      member: { id: owner.id, name, role: owner.role },
      ...token,
    };
  };
