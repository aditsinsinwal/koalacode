/**
 * Issue #122. Picks the lines worth reading out of a command's output: the tests that failed, or
 * the end of the output when no test is named.
 *
 * Purity: pure. Reads: only its arguments.
 */

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'g');

/** Lines of a failing test's detail block that say nothing about the failure. */
const NOISE = /^\s*(duration_ms: |type: '|.*\bnode:(internal|async_hooks)\b|.*\(<anonymous>\)$)/;

/** A test that failed because a test inside it did. The inner test is the one to read. */
const PARENT = /^\s*failureType: 'subtestsFailed'$/;

const DETAIL_LINES = 30;

export interface ExcerptOptions {
  maxLines: number;
  /** Lines to leave out when the output names no failing test. */
  drop?: RegExp | undefined;
}

interface Failure {
  title: string;
  detail: string[];
}

/** Failing tests in Node's TAP output. A failure marked TODO or SKIP is not one. */
function tapFailures(lines: readonly string[]): Failure[] {
  const failures: Failure[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = /^( *)(not ok \d+ - .*)$/.exec(lines[i] ?? '');
    if (!match) continue;
    const [, indent = '', title = ''] = match;
    if (/ # (?:TODO|SKIP)\b/.test(title)) continue;
    const detail: string[] = [];
    if (lines[i + 1] === `${indent}  ---`) {
      for (i += 2; i < lines.length && lines[i] !== `${indent}  ...`; i++) {
        detail.push((lines[i] ?? '').slice(indent.length));
      }
    }
    if (detail.some((line) => PARENT.test(line))) continue;
    const kept = detail.filter((line) => !NOISE.test(line));
    const more = kept.length - DETAIL_LINES;
    failures.push({
      title,
      detail: more > 0 ? [...kept.slice(0, DETAIL_LINES), `  (${more} more lines)`] : kept,
    });
  }
  return failures;
}

/**
 * At most `maxLines` lines and one note. Every failing test is named before any detail is cut, as
 * far as the lines allow.
 */
export function failureExcerpt(output: string, options: ExcerptOptions): string {
  const lines = output.replace(ANSI, '').split(/\r?\n/);
  const failures = tapFailures(lines);
  if (failures.length > 0) {
    const out: string[] = [];
    let unnamed = 0;
    failures.forEach((failure, index) => {
      const later = failures.length - index - 1;
      if (out.length + 1 + failure.detail.length + later <= options.maxLines) {
        out.push(failure.title, ...failure.detail);
      } else if (out.length < options.maxLines) {
        out.push(failure.title);
      } else {
        unnamed++;
      }
    });
    if (unnamed > 0) out.push(`(${unnamed} more failing tests)`);
    return out.join('\n');
  }
  const kept = lines.filter((line) => !options.drop?.test(line));
  while (kept.length > 0 && kept[kept.length - 1]?.trim() === '') kept.pop();
  const earlier = kept.length - options.maxLines;
  if (earlier <= 0) return kept.join('\n');
  return [`(${earlier} earlier lines)`, ...kept.slice(-options.maxLines)].join('\n');
}

export interface TestSummary {
  tests: number;
  pass: number;
  fail: number;
  skipped: number;
}

/** The totals Node prints at the end of a test run, or undefined when any of them is missing. */
export function testSummary(output: string): TestSummary | undefined {
  const count = (name: string) => {
    const found = new RegExp(`^# ${name} (\\d+)$`, 'm').exec(output)?.[1];
    return found === undefined ? undefined : Number(found);
  };
  const [tests, pass, fail, skipped] = ['tests', 'pass', 'fail', 'skipped'].map(count);
  if (tests === undefined || pass === undefined || fail === undefined || skipped === undefined) {
    return undefined;
  }
  return { tests, pass, fail, skipped };
}
