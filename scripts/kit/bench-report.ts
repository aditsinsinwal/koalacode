/**
 * KC-115, KC-156. What `scripts/kc bench` makes of its figures (D-119).
 *
 * Purity: pure. Reads: only its arguments.
 */
export interface Measured {
  name: string;
  /** Milliseconds of each run that gave the right answer. */
  samples: readonly number[];
  /** Runs that crashed, or gave a wrong answer or none. */
  errors: number;
  /** How many samples there have to be. */
  wanted: number;
  /** p95 has to be under it. `null` when there is no target. */
  targetMs: number | null;
}

export interface Row {
  name: string;
  result: 'passed' | 'failed' | 'unknown';
  /** Why it is not good. Empty when it passed. */
  reason: string;
  /** `null` is unknown. */
  p50: number | null;
  p95: number | null;
  samples: number;
  errors: number;
  targetMs: number | null;
}

/** By nearest rank. `null` without samples. */
export function percentile(samples: readonly number[], percent: number): number | null {
  const sorted = samples.toSorted((a, b) => a - b);
  return sorted[Math.ceil((percent / 100) * sorted.length) - 1] ?? null;
}

export function judge({ name, samples, errors, wanted, targetMs }: Measured): Row {
  const enough = samples.length > 0 && samples.length >= wanted;
  const p50 = enough ? percentile(samples, 50) : null;
  const p95 = enough ? percentile(samples, 95) : null;
  const row = { name, p50, p95, samples: samples.length, errors, targetMs };
  if (errors > 0) {
    return { ...row, result: 'failed', reason: `${errors} ${errors === 1 ? 'error' : 'errors'}` };
  }
  if (p95 === null) {
    return {
      ...row,
      result: 'unknown',
      reason: `${samples.length} samples, and it needs ${wanted}`,
    };
  }
  if (targetMs !== null && p95 >= targetMs) {
    return { ...row, result: 'failed', reason: `p95 is not under ${targetMs} ms` };
  }
  return { ...row, result: 'passed', reason: '' };
}

/** How often a hook is measured while it misses its target. */
export const ROUNDS = 3;

/** Too slow, with every answer right. Only this is measured again: an error or a missing sample is not. */
export const isTooSlow = ({ p95, targetMs, errors, result }: Row): boolean =>
  result === 'failed' && errors === 0 && p95 !== null && targetMs !== null && p95 >= targetMs;

/** The last of these rounds of one hook, which says what p95 was in those before it. */
export function lastRound(rounds: readonly [Row, ...Row[]]): Row {
  const last = rounds.at(-1) ?? rounds[0];
  const before = rounds.slice(0, -1).map(({ p95 }) => shown(p95));
  if (before.length === 0) return last;
  const missed = `p95 of earlier rounds: ${before.join(', ')}`;
  return { ...last, reason: last.reason === '' ? missed : `${last.reason}. ${missed}` };
}

export const isGood = (rows: readonly Row[]): boolean =>
  rows.length > 0 && rows.every(({ result }) => result === 'passed');

/** Where a missed target is only reported, until the hooks are faster (D-119). */
const reportsOnly = (platform: string): boolean => platform === 'darwin';

/** Whether the bench succeeds there. An error or a missing sample never does. */
export const succeedsOn = (platform: string, rows: readonly Row[]): boolean =>
  isGood(rows) ||
  (reportsOnly(platform) &&
    isGood(rows.map((row) => (isTooSlow(row) ? { ...row, result: 'passed' } : row))));

/** Said below the table when a missed target didn't fail the bench. */
export const missedNote = (platform: string, rows: readonly Row[]): string =>
  succeedsOn(platform, rows) && rows.some(isTooSlow)
    ? 'A target was missed. On macOS that is reported and does not fail the check (D-119).\n'
    : '';

const HEADER = ['Measured', 'p50', 'p95', 'Target', 'Samples', 'Errors', 'Result', 'Reason'];
const shown = (ms: number | null): string => (ms === null ? 'unknown' : ms.toFixed(1));

export function benchTable(
  rows: readonly Row[],
  { platform, node }: { platform: string; node: string },
): string {
  const lines = rows.map((row) => [
    row.name,
    shown(row.p50),
    shown(row.p95),
    row.targetMs === null ? 'none' : `< ${row.targetMs}`,
    String(row.samples),
    String(row.errors),
    row.result,
    row.reason,
  ]);
  const table = [HEADER, HEADER.map(() => ''), ...lines];
  const widths = HEADER.map((_, column) =>
    Math.max(...table.map((line) => line[column]?.length ?? 0)),
  );
  const text = table.map((line, index) => {
    const fill = index === 1 ? '-' : ' ';
    return `| ${widths.map((width, column) => (line[column] ?? '').padEnd(width, fill)).join(' | ')} |`;
  });
  return [
    `Latency in ms over loopback, on ${platform}, Node ${node}. On a LAN it is unknown.`,
    '',
    ...text,
  ].join('\n');
}
