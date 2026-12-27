/**
 * KC-116. The one check for a timestamp.
 *
 * Purity: pure.
 * Reads: only its argument.
 */
const FORM = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * Milliseconds since 1970, or `null` unless `at` is a real UTC time in exactly the form
 * `2026-12-26T00:00:00.000Z`.
 */
export function parseTime(at: unknown): number | null {
  if (typeof at !== 'string' || !FORM.test(at)) return null;
  const ms = Date.parse(at);
  // Date.parse moves a date such as 30 February into the next month, so compare it with the input.
  return !Number.isNaN(ms) && new Date(ms).toISOString() === at ? ms : null;
}
