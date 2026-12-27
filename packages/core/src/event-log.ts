/**
 * KC-101. The hash chain over the event log. Changing or moving an event breaks it, and so does
 * removing one, except at the end: compare `lastHash` with a trusted copy to notice that (D-103).
 *
 * Purity: pure. SHA-256 comes from `node:crypto`, which gives the same answer every time (D-103).
 * Reads: only its arguments.
 */
import { createHash } from 'node:crypto';

import { canonicalJson } from './canonical.ts';
import type { EventKind, RoomEvent } from './events.ts';
import type { Id } from './ids.ts';
import { redactValue } from './redact.ts';
import { type Checked, refuse } from './refusal.ts';

/** An event before it joins the chain. */
export type UnsealedEvent<K extends EventKind = EventKind> = {
  [P in K]: Omit<RoomEvent<P>, 'prev_hash' | 'hash'>;
}[K];

export interface ChainSummary {
  events: number;
  /** What the next event's `prev_hash` has to be. The start hash when there are no events. */
  lastHash: string | null;
}

export interface ChainBroken {
  ok: false;
  code: 'chainBroken';
  /** The first event that does not fit. */
  index: number;
  /** `null` when the event has no readable id. */
  eventId: Id | null;
  /** `prev-hash`: it does not follow the event before it. `hash`: its own content was changed. */
  problem: 'prev-hash' | 'hash';
}

/** Names the format, so that a later one can't be mistaken for it. */
const FORMAT = 'koalacode-event-1\n';

/** Redacts an event and links it to the one before. Store the result, not the event passed in. */
export function sealEvent<K extends EventKind>(
  event: UnsealedEvent<K>,
  prevHash: string | null,
): Checked<RoomEvent<K>> {
  if (
    prevHash !== null &&
    (typeof prevHash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(prevHash))
  ) {
    return refuse('prev_hash', 'bad-format');
  }
  const redacted = redactValue<object>(event) as Partial<RoomEvent> | null | undefined;
  if (typeof redacted !== 'object' || redacted === null || Array.isArray(redacted)) {
    return refuse(null, 'wrong-type');
  }
  const { hash: _hash, ...content } = redacted;
  const linked = { ...content, prev_hash: prevHash };
  const hash = hashOf(linked);
  if (!hash.ok) return hash;
  return { ok: true, value: { ...linked, hash: hash.value } as RoomEvent<K> };
}

/**
 * `startHash` is `null` for a whole log, or the `cutHash` of the last checkpoint after a prune.
 * Something that is not a list, or can't be read, is a broken chain.
 */
export function verifyChain(
  events: readonly RoomEvent[],
  startHash: string | null,
): { ok: true; value: ChainSummary } | ChainBroken {
  let lastHash = startHash;
  let index = 0;
  const broken = (problem: ChainBroken['problem'], id?: unknown): ChainBroken => ({
    ok: false,
    code: 'chainBroken',
    index,
    eventId: typeof id === 'string' ? id : null,
    problem,
  });
  try {
    if (!Array.isArray(events)) return broken('hash');
    for (const { length } = events; index < length; index += 1) {
      const { hash, ...content } = copyOf(events[index]);
      if (content.prev_hash !== lastHash) return broken('prev-hash', content.event_id);
      const expected = hashOf(content);
      if (!expected.ok || hash !== expected.value) return broken('hash', content.event_id);
      lastHash = expected.value;
    }
  } catch {
    // A proxy threw.
    return broken('hash');
  }
  return { ok: true, value: { events: index, lastHash } };
}

/** The log may come from a file, so an entry can be anything. An unreadable one has no fields. */
function copyOf(event: RoomEvent | null | undefined): Partial<RoomEvent> {
  try {
    return { ...event };
  } catch {
    return {};
  }
}

function hashOf(content: object): Checked<string> {
  const text = canonicalJson(content);
  if (!text.ok) return text;
  const digest = createHash('sha256').update(FORMAT).update(text.value, 'utf8').digest('hex');
  return { ok: true, value: `sha256:${digest}` };
}
