/**
 * KC-111. Tokens, invite codes and the setup code: making, storing and checking them (D-111).
 *
 * Reads and writes: random bytes, and the store through the transaction it is given.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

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

const random = (bytes: number): string => randomBytes(bytes).toString('base64url');
const newSecret = (prefix: 'kc' | 'inv' | 'setup'): string => `${prefix}_${random(32)}`;
const digest = (secret: string): Buffer => createHash('sha256').update(secret).digest();
const hashOf = (secret: string): string => digest(secret).toString('hex');

export const newId = (prefix: 'r' | 'm' | 'e' | 'l' | 'a' | 'd' | 't' | 'h' | 'n' | 'k'): Id =>
  `${prefix}_${random(16)}`;
/** The key of every `SaltedHash` in a room. */
export const newSalt = (): string => random(32);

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

/** Who sent the request, and the hash that their requests are counted by. */
export function identify(
  tx: ReadTx,
  authorization: string | undefined,
): { member: Member; tokenHash: string } {
  const [scheme = '', token = '', ...rest] = (authorization ?? '').split(' ');
  if (scheme.toLowerCase() !== 'bearer' || !/^kc_[\w-]+$/.test(token) || rest.length > 0) {
    return refuseToken('missing');
  }
  const tokenHash = hashOf(token);
  const known = tx.token(tokenHash);
  const member = known === null ? null : tx.member(known.memberId);
  if (known === null || member === null) return refuseToken('unknown');
  if (known.revokedAt !== null || member.state === 'forgotten') return refuseToken('revoked');
  if (known.expiresAt !== null && known.expiresAt <= tx.now) return refuseToken('expired');
  return { member, tokenHash };
}
