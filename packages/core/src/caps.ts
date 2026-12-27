/**
 * KC-107. Counts a person's use for the day and applies the owner's caps (D-108).
 *
 * Purity: pure. The caller passes the time.
 * Reads: only its arguments.
 */
import type { ErrorParams, Failure } from './errors.ts';
import type { RoomEvent } from './events.ts';
import type { Id, Timestamp } from './ids.ts';
import type { HumanPrincipal } from './principals.ts';
import { type Checked, refuse } from './refusal.ts';
import type { Result } from './result.ts';
import type { UsageCaps } from './settings.ts';
import { parseTime } from './time.ts';

export type CapName = ErrorParams['capReached']['cap'];

export interface Usage {
  toolCallsToday: number;
  approvalsToday: number;
  resetsAt: Timestamp;
}

const DAY_MS = 86_400_000;

/** The next 00:00 UTC after `now`. At exactly 00:00 it is the next day's. */
export function capsResetAt(now: Timestamp): Checked<Timestamp> {
  const ms = parseTime(now);
  if (ms === null) return refuse('now', 'bad-format');
  const resetsAt = new Date((Math.floor(ms / DAY_MS) + 1) * DAY_MS).toISOString();
  // The day after 9999-12-31 can't be written as a `Timestamp`.
  return parseTime(resetsAt) === null ? refuse('now', 'bad-format') : { ok: true, value: resetsAt };
}

/** Whether a count or a limit is a whole number of at least 0, whatever its type says. */
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

/**
 * Says if a request fits under a cap, and the count after it. `used` is today's count without this
 * request. `counted` is true when this very call was counted before, on any day. Anything but `true`
 * counts as false. A malformed count, limit or cap name is refused, also for a counted call.
 */
export function checkCap(
  caps: UsageCaps,
  cap: CapName,
  request: { used: number; counted: boolean },
  now: Timestamp,
): Result<{ used: number }, Failure<'capReached' | 'invalidInput'>> {
  const reset = capsResetAt(now);
  if (!reset.ok) return reset;
  const used = request?.used;
  if (!isCount(used)) return refuse('used', 'not-allowed');
  const known = cap === 'toolCallsPerDay' || cap === 'approvalsPerDay';
  const limit = known ? caps?.[cap] : undefined;
  if (limit !== null && !isCount(limit)) return refuse('caps', 'not-allowed');
  if (request.counted === true) return { ok: true, value: { used } };
  if (limit === null || used < limit) return { ok: true, value: { used: used + 1 } };
  return { ok: false, code: 'capReached', params: { cap, limit, resetsAt: reset.value } };
}

const dayOf = (ts: Timestamp) => ts.slice(0, 10);

/** Keeps the earliest day on which each id was seen. */
function noteDay(firstDays: Map<Id, string>, id: Id, day: string): void {
  const known = firstDays.get(id);
  if (known === undefined || day < known) firstDays.set(id, day);
}

function countOn(firstDays: Map<Id, string>, today: string): number {
  let count = 0;
  for (const day of firstDays.values()) if (day === today) count += 1;
  return count;
}

/**
 * Counts one person's use on the UTC day of `now`. The events may be in any order. Pass earlier days
 * too, because an id counts only on the day it was first seen.
 */
export function usageToday(
  events: readonly RoomEvent[],
  person: HumanPrincipal,
  now: Timestamp,
): Checked<Usage> {
  const reset = capsResetAt(now);
  if (!reset.ok) return reset;
  const calls = new Map<Id, string>();
  const approvals = new Map<Id, string>();
  for (const event of events) {
    if (event.on_behalf_of !== person || parseTime(event.ts) === null) continue;
    const day = dayOf(event.ts);
    if (event.kind === 'approval.requested') noteDay(approvals, event.data.approvalId, day);
    // A call the cap refused was never let in, so it does not count.
    if (event.kind === 'tool.decided' && event.data.code !== 'capReached') {
      noteDay(calls, event.data.callId, day);
    }
  }
  const today = dayOf(now);
  return {
    ok: true,
    value: {
      toolCallsToday: countOn(calls, today),
      approvalsToday: countOn(approvals, today),
      resetsAt: reset.value,
    },
  };
}
