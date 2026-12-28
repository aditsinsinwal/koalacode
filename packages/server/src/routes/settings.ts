/**
 * KC-126. Reading and changing the room's settings (D-117).
 *
 * Reads and writes: the store, through the transaction it is given.
 */
import type { ResponseOf, RoomSettings } from '@koalacode/core';

import { record } from '../record.ts';
import { isSame, settingsOf, storedRoomName } from '../rules.ts';
import type { ReadTx, WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

export const readSettings = (
  _call: Call<'GET /v1/settings'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/settings'> => settingsOf(tx);

export function changeSettings(
  call: Call<'PATCH /v1/settings'>,
  tx: WriteTx,
): ResponseOf<'PATCH /v1/settings'> {
  const settings = settingsOf(tx);
  const next: RoomSettings = { ...settings, ...call.body };
  const { roomName } = call.body;
  if (roomName !== undefined) next.roomName = storedRoomName(roomName);
  const names = Object.keys(call.body) as (keyof RoomSettings)[];
  const changed = names.filter((name) => !isSame(next[name], settings[name]));
  if (changed.length === 0) return settings;
  tx.saveSettings(next);
  record(tx, call, 'settings.changed', { changed });
  return next;
}
