/**
 * KC-120. Checkpoints: the text that is signed, the check of the signature, and the check of a log that
 * starts after a prune (D-121, 3 and 4).
 *
 * Purity: pure. Ed25519 comes from `node:crypto`. Checking a signature gives the same answer every time.
 * Reads: only its arguments.
 */
import { createPublicKey, verify } from 'node:crypto';

import { canonicalJson } from './canonical.ts';
import { type ChainBroken, type ChainSummary, verifyChain } from './event-log.ts';
import type { Checkpoint, RoomEvent } from './events.ts';
import type { Checked } from './refusal.ts';

export interface CheckpointInvalid {
  ok: false;
  code: 'checkpointInvalid';
  /** The first checkpoint that is not signed by this key, or is older than the one before it. */
  index: number;
}

/** Names the format, so that a later one can't be mistaken for it. */
const FORMAT = 'koalacode-checkpoint-1\n';

/** What the room's key signs. */
export function checkpointText(checkpoint: Omit<Checkpoint, 'signature'>): Checked<string> {
  const text = canonicalJson(checkpoint);
  return text.ok ? { ok: true, value: FORMAT + text.value } : text;
}

/** `publicKey` is base64url. False for whatever can't be read, too. */
export function verifyCheckpoint(checkpoint: Checkpoint, publicKey: string): boolean {
  try {
    const { signature, ...content } = checkpoint;
    const text = checkpointText(content);
    if (!text.ok || !isBase64url(signature) || !isBase64url(publicKey)) return false;
    const jwk = { kty: 'OKP', crv: 'Ed25519', x: publicKey };
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    return verify(null, Buffer.from(text.value), key, Buffer.from(signature, 'base64url'));
  } catch {
    return false;
  }
}

/** Checks a whole export: every checkpoint, and that the events follow the newest one without a gap. */
export function verifyLog(log: {
  events: readonly RoomEvent[];
  /** Oldest first. */
  checkpoints: readonly Checkpoint[];
  /** `null` when the room has no key yet. */
  publicKey: string | null;
}): { ok: true; value: ChainSummary } | ChainBroken | CheckpointInvalid {
  let index = 0;
  const invalid = (): CheckpointInvalid => ({ ok: false, code: 'checkpointInvalid', index });
  try {
    const { events, checkpoints, publicKey } = log;
    if (!Array.isArray(checkpoints)) return invalid();
    let last: Checkpoint | null = null;
    for (; index < checkpoints.length; index += 1) {
      const checkpoint: Checkpoint = { ...checkpoints[index] };
      if (publicKey === null || !verifyCheckpoint(checkpoint, publicKey)) return invalid();
      if (last !== null && checkpoint.ts < last.ts) return invalid();
      last = checkpoint;
    }
    return verifyChain(events, last?.cutHash ?? null);
  } catch {
    return invalid();
  }
}

/** Node also reads other spellings of the same bytes, which nobody signed or gave out. */
const isBase64url = (text: string): boolean =>
  typeof text === 'string' && Buffer.from(text, 'base64url').toString('base64url') === text;
