/**
 * KC-130. POST /v1/dashboard/links (D-124, 2).
 *
 * Reads and writes: the links in memory. The time is the transaction's.
 */
import type { ResponseOf } from '@koalacode/core';

import type { Sessions } from '../dashboard/sessions.ts';
import type { WriteTx } from '../store/store.ts';
import type { Call } from './route.ts';

export const makeLink =
  (sessions: Sessions) =>
  (
    { tokenHash }: Call<'POST /v1/dashboard/links'>,
    tx: WriteTx,
  ): ResponseOf<'POST /v1/dashboard/links'> => {
    const { secret: code, expiresAt } = sessions.addLink(tokenHash, tx.now);
    return { code, expiresAt };
  };
