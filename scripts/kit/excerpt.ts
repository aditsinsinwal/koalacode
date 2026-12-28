/**
 * Issue #122. Picks the lines worth reading out of a command's output: the tests that failed, or
 * the start and the end of the output when no test is named.
 *
 * Purity: pure. Reads: only its arguments.
 */

const ESC = String.fromCharCode(27);
const BELL = String.fromCharCode(7);

/** Colour and cursor codes, and the codes a terminal reads as a link. */
const ANSI = new RegExp(
  `${ESC}(?:\\[[0-9;?]*[ -/]*[@-~]|\\][^${BELL}${ESC}]*(?:${BELL}|${ESC}\\\\))`,
  'g',
);

/** Lines of a failing test's detail block that say nothing about the failure. */
const NOISE = /^\s*(duration_ms: |type: '|.*\bnode:(internal|async_hooks)\b|.*\(<anonymous>\)$)/;

/** A test that failed because a test inside it did. The inner test is the one to read. */
const PARENT = /^\s*failureType: 'subtestsFailed'$/;

/** A test file that failed as a whole: Node gives the exit code of the process that ran it. */
const FILE = /^\s*exitCode: /;

const DETAIL_LINES = 30;

/** One line can be a whole built file. A longer line is cut, and says by how much. */
const LINE_CHARS = 500;

const cut = (line: string) =>
  line.length <= LINE_CHARS
    ? line
    : `${line.slice(0, LINE_CHARS)} (${line.length - LINE_CHARS} more characters)`;

export interface ExcerptOptions {
  maxLines: number;
  /** Lines to leave out when the output names no failing test. */
  drop?: RegExp | undefined;
}

interface Failure {
  title: string;
  detail: string[];
}

/**
 * What a test file printed before it failed as a whole. Node reports an import error, a throw
 * outside a test or an early exit as comment lines above the file's own `not ok`.
 */
function printedBefore(lines: readonly string[], at: number, indent: string): string[] {
  const comment = `${indent}#`;
  const printed: string[] = [];
  if (!lines[at - 1]?.startsWith(`${comment} Subtest: `)) return printed;
  for (let i = at - 2; i >= 0; i--) {
    const line = lines[i] ?? '';
    if (!line.startsWith(comment) || line.startsWith(`${comment} Subtest: `)) break;
    printed.unshift(`    ${line.slice(comment.length).replace(/^ /, '')}`);
  }
  return printed;
}

/** Failing tests in Node's TAP output. A failure marked TODO or SKIP is not one. */
function tapFailures(lines: readonly string[]): Failure[] {
  const failures: Failure[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = /^( *)(not ok \d+ - .*)$/.exec(lines[i] ?? '');
    if (!match) continue;
    const [, indent = '', title = ''] = match;
    if (/ # (?:TODO|SKIP)\b/.test(title)) continue;
    const at = i;
    const detail: string[] = [];
    if (lines[i + 1] === `${indent}  ---`) {
      for (i += 2; i < lines.length && lines[i] !== `${indent}  ...`; i++) {
        detail.push((lines[i] ?? '').slice(indent.length));
      }
    }
    if (detail.some((line) => PARENT.test(line))) continue;
    if (detail.some((line) => FILE.test(line))) {
      const printed = printedBefore(lines, at, indent);
      if (printed.length > 0) detail.push('  printed: |-', ...printed);
    }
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
 * At most `maxLines` lines and one note, each line cut to a fixed length. Every failing test is
 * named before any detail is cut, as far as the lines allow. Output that names no failing test
 * keeps its first quarter as well as its end: a compiler prints the cause first, and a script's
 * closing lines can be long.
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
    return out.map(cut).join('\n');
  }
  const kept = lines.filter((line) => !options.drop?.test(line));
  while (kept.length > 0 && kept[kept.length - 1]?.trim() === '') kept.pop();
  const leftOut = kept.length - options.maxLines;
  if (leftOut <= 0) return kept.map(cut).join('\n');
  const start = Math.floor(options.maxLines / 4);
  return [...kept.slice(0, start), `(${leftOut} lines left out)`, ...kept.slice(start + leftOut)]
    .map(cut)
    .join('\n');
}

/**
 * The names of the tests that passed at the top level. Node reports a test file that registered
 * no test as one passing test named after the file, so the caller looks for file paths in these.
 */
export function topLevelPasses(output: string): string[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const name = /^ok \d+ - (.*)$/.exec(line)?.[1];
    return name === undefined || / # (?:TODO|SKIP)\b/.test(name) ? [] : [name];
  });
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
