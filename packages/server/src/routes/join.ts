/**
 * KC-111. POST /v1/join.
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import type { ResponseOf } from '@koalacode/core';

import { issueToken, redeemInvite } from '../access.ts';
import { person, record } from '../record.ts';
import { refuseToken } from '../refusal.ts';
import type { WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

export function join(
  { body, context }: Call<'POST /v1/join'>,
  tx: WriteTx,
): ResponseOf<'POST /v1/join'> {
  const member = redeemInvite(tx, body.inviteCode);
  const room = tx.room() ?? refuseToken('invite-invalid');
  if (member.state === 'invited') tx.saveMember({ ...member, state: 'active', joinedAt: tx.now });
  const { id, name, role } = member;
  const token = issueToken(tx, id);
  record(tx, { actor: person(id), context }, 'member.joined', { memberId: id, role });
  return {
    room: { id: room.id, name: room.settings.roomName },
    member: { id, name, role },
    ...token,
  };
}
