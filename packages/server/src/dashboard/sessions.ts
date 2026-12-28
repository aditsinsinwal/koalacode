/**
 * KC-130. The dashboard's links and sessions (D-124, 2 to 7).
 *
 * Reads and writes: random bytes, and its own tables in memory, which hold only hashes. The time is an
 * argument.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

import type { Timestamp } from '@koalacode/core';

import { hashOf, newSecret, random } from '../access.ts';

const LINK_MS = 5 * 60_000;
const SESSION_MS = 12 * 3_600_000;
/** Of each kind, for one room token. */
const MOST = 5;

interface Entry {
  /** Whose secret it is: the hash of a room token. */
  tokenHash: string;
  expiresAt: Timestamp;
}

/** Secrets of one kind by their hash, the oldest first. */
class Secrets {
  readonly #entries = new Map<string, Entry>();
  readonly #lifeMs: number;

  constructor(lifeMs: number) {
    this.#lifeMs = lifeMs;
  }

  /** Ends the token's oldest secret when it has too many. */
  add(secret: string, tokenHash: string, now: Timestamp): Timestamp {
    for (const [hash, { expiresAt }] of this.#entries) {
      if (expiresAt <= now) this.#entries.delete(hash);
    }
    const own = [...this.#entries].filter(([, entry]) => entry.tokenHash === tokenHash);
    for (const [hash] of own.slice(0, Math.max(0, own.length - MOST + 1))) {
      this.#entries.delete(hash);
    }
    const expiresAt = new Date(Date.parse(now) + this.#lifeMs).toISOString();
    this.#entries.set(hashOf(secret), { tokenHash, expiresAt });
    return expiresAt;
  }

  /** The hash of the room token it belongs to, or `null` when it is unknown or over. */
  find(secret: string, now: Timestamp): string | null {
    const entry = this.#entries.get(hashOf(secret));
    return entry === undefined || entry.expiresAt <= now ? null : entry.tokenHash;
  }

  end(secret: string): void {
    this.#entries.delete(hashOf(secret));
  }
}

export class Sessions {
  readonly #links = new Secrets(LINK_MS);
  readonly #sessions = new Secrets(SESSION_MS);

  addLink(tokenHash: string, now: Timestamp): { secret: string; expiresAt: Timestamp } {
    const secret = newSecret('dash');
    return { secret, expiresAt: this.#links.add(secret, tokenHash, now) };
  }

  /** Uses the link up. Returns the hash of the room token that made it, or `null`. */
  useLink(code: string, now: Timestamp): string | null {
    const tokenHash = this.#links.find(code, now);
    this.#links.end(code);
    return tokenHash;
  }

  /** Returns the secret for the cookie. */
  start(tokenHash: string, now: Timestamp): string {
    const secret = random(32);
    this.#sessions.add(secret, tokenHash, now);
    return secret;
  }

  find(secret: string, now: Timestamp): string | null {
    return this.#sessions.find(secret, now);
  }

  end(secret: string): void {
    this.#sessions.end(secret);
  }
}

/** The token in the forms of a session. It is made from the cookie's secret, so there is nothing to store. */
export const formToken = (secret: string): string =>
  createHmac('sha256', secret).update('koalacode dashboard form').digest('base64url');

/** Compares hashes, so the time it takes says nothing about the secret. */
export const isSameSecret = (one: string, other: string): boolean =>
  timingSafeEqual(Buffer.from(hashOf(one)), Buffer.from(hashOf(other)));
