/**
 * KC-111. KC-130. KC-147. Tokens, invite codes, the setup code and the dashboard's secrets: making, storing and checking them (D-111).
 *
 * Reads and writes: random bytes, and the store through the transaction it is given.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import {
  type Id,
  type Invite,
  type IssuedToken,
  LIMITS,
  type Member,
  type Timestamp,
} from '@koalacode/core';

import { refuseToken } from './refusal.ts';
import type { ReadTx, WriteTx } from './store/store.ts';

export const random = (bytes: number): string => randomBytes(bytes).toString('base64url');
export const newSecret = (prefix: 'kc' | 'inv' | 'setup' | 'dash'): string =>
  `${prefix}_${random(32)}`;
const digest = (secret: string): Buffer => createHash('sha256').update(secret).digest();
export const hashOf = (secret: string): string => digest(secret).toString('hex');

export const newId = (prefix: 'r' | 'm' | 'e' | 'l' | 'a' | 'd' | 't' | 'h' | 'n' | 'k'): Id =>
  `${prefix}_${random(16)}`;
/**
 * The key of a member's `SaltedHash`es (D-126). It comes from a salt that never leaves the server, made for the
 * room's first session. So nobody can work out another member's key.
 */
export function memberKey(tx: WriteTx, memberId: Id): string {
  let salt = tx.key('member_salt');
  if (salt === null) {
    salt = random(32);
    tx.addKey('member_salt', salt);
  }
  return createHmac('sha256', salt).update(memberId).digest('base64url');
}

/** The code that makes the room. It is only ever in memory. */
export class SetupCode {
  #code: string | null = newSecret('setup');

  /** `null` once it is spent. */
  get code(): string | null {
    return this.#code;
  }

  /** Takes the same time for every wrong code. */
  matches(code: string): boolean {
    return this.#code !== null && timingSafeEqual(digest(code), digest(this.#code));
  }

  spend(): void {
    this.#code = null;
  }
}

export function issueToken(tx: WriteTx, memberId: Id): IssuedToken {
  const token = newSecret('kc');
  const expiresAt = null;
  tx.addToken({ hash: hashOf(token), memberId, expiresAt });
  return { token, expiresAt };
}

export function issueInvite(tx: WriteTx, memberId: Id): Invite {
  const code = newSecret('inv');
  const expiresAt = hoursAfter(tx.now, LIMITS.inviteHours);
  tx.addInvite({ hash: hashOf(code), memberId, expiresAt });
  return { code, expiresAt };
}

const hoursAfter = (time: Timestamp, hours: number): Timestamp =>
  new Date(Date.parse(time) + hours * 3_600_000).toISOString();

/** Uses the invite up. Every code that does not work gets the same refusal. */
export function redeemInvite(tx: WriteTx, code: string): Member {
  const memberId = tx.useInvite(hashOf(code));
  const member = memberId === null ? null : tx.member(memberId);
  return member === null || member.state === 'forgotten' ? refuseToken('invite-invalid') : member;
}

/** The hash of the token in an `Authorization` header, or `null` when it has none. */
export function bearerHash(authorization: string | undefined): string | null {
  const [scheme = '', token = '', ...rest] = (authorization ?? '').split(' ');
  if (scheme.toLowerCase() !== 'bearer' || !/^kc_[\w-]+$/.test(token) || rest.length > 0) {
    return null;
  }
  return hashOf(token);
}

/** The member whose token has this hash. Refuses one that doesn't work, or no longer. */
export function identify(tx: ReadTx, tokenHash: string | null): Member {
  if (tokenHash === null) return refuseToken('missing');
  const known = tx.token(tokenHash);
  const member = known === null ? null : tx.member(known.memberId);
  if (known === null || member === null) return refuseToken('unknown');
  if (known.revokedAt !== null || member.state === 'forgotten') return refuseToken('revoked');
  if (known.expiresAt !== null && known.expiresAt <= tx.now) return refuseToken('expired');
  return member;
}
