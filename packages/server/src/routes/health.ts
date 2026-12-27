/**
 * KC-111. GET /v1/health.
 *
 * Reads: whether there is a room, and the version in package.json.
 */
import { API_VERSION, type ResponseOf } from '@koalacode/core';

import manifest from '../../package.json' with { type: 'json' };
import type { ReadTx } from '../store/store.ts';
import type { Call } from './route.ts';

export const health = (
  _call: Call<'GET /v1/health'>,
  tx: ReadTx,
): ResponseOf<'GET /v1/health'> => ({
  status: 'ok',
  apiVersion: API_VERSION,
  serverVersion: manifest.version,
  roomReady: tx.room() !== null,
});
