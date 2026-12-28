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

export interface DigestOptions {
  /** How many characters of lines to keep. The line that goes past it is the last one kept. */
  budget: number;
  /** How many of the first lines the caller already holds. They are read and not kept again. */
  skip?: number;
}

export interface Digest {
  lines: string[];
  /** Failing tests that are not among the lines, because the budget was spent. */
  unnamed: number;
}

const FAILED = /^( *)not ok \d+ - /;
const NOT_RUN = / # (?:TODO|SKIP)\b/;
const COMMENT = /^ *#/;
const TOP_PASS = /^ok \d+ - /;

/** What a failing test file printed is cut to `DETAIL_LINES` lines, so more is never read. */
const COMMENT_LINES = 40;

const count = (lines: number) => (lines === 1 ? '1 line' : `${lines} lines`);

/**
 * The lines of a test run that `failureExcerpt` and `topLevelPasses` read: each failing test with
 * its detail and the comment lines right above it, and the tests that passed at the top level.
 * Every run of other lines becomes one line that says how many were left out. That line is not a
 * comment, so comment lines from before it are never read as what a later test file printed.
 *
 * The lines are read one at a time, so the caller need not hold them all.
 */
export function tapDigest(lines: Iterable<string>, options: DigestOptions): Digest {
  const out: string[] = [];
  const skip = options.skip ?? 0;
  let left = options.budget;
  let unnamed = 0;
  let index = 0;
  /** Lines left out since the last line kept. */
  let dropped = 0;
  /** The comment lines just read, which a failing test may follow, and how many came before. */
  let comments: { line: string; own: boolean }[] = [];
  let earlier = 0;
  /** After the title of a failing test: the line that opens its detail, if it has any. */
  let opener: { line: string; indent: string; keep: boolean; counted: boolean } | undefined;
  /** Inside the detail of a failing test. */
  let block: { closer: string; indent: string; keep: boolean; counted: boolean } | undefined;

  const gap = (indent = '') => {
    if (dropped > 0) out.push(`${indent}(${count(dropped)} left out)`);
    dropped = 0;
  };
  const keep = (line: string) => {
    out.push(line);
    left -= line.length + 1;
  };
  const forget = () => {
    dropped += earlier + comments.filter((comment) => comment.own).length;
    comments = [];
    earlier = 0;
  };
  const keepComments = (indent: string) => {
    if (earlier > 0) out.push(`${indent}# (${count(earlier)} left out)`);
    for (const comment of comments) if (comment.own) keep(comment.line);
    comments = [];
    earlier = 0;
  };

  for (const raw of lines) {
    const own = index++ >= skip;
    const line = (raw.includes(ESC) ? raw.replace(ANSI, '') : raw).replace(/\r$/, '');
    if (block !== undefined) {
      const closes = line === block.closer;
      if (block.counted && PARENT.test(line)) {
        // A test that failed because one inside it did is not a failing test of its own.
        unnamed--;
        block.counted = false;
      }
      if (own && block.keep && (closes || left > 0)) {
        gap(`${block.indent}  `);
        if (closes) out.push(raw);
        else keep(raw);
      } else if (own) {
        dropped++;
      }
      if (closes) block = undefined;
      continue;
    }
    if (opener !== undefined) {
      const { line: opens, indent, keep: kept, counted } = opener;
      opener = undefined;
      if (line === opens) {
        block = { closer: `${indent}  ...`, indent, keep: kept, counted };
        if (own && kept) keep(raw);
        else if (own) dropped++;
        continue;
      }
    }
    const indent = FAILED.exec(line)?.[1];
    if (indent !== undefined) {
      const failed = !NOT_RUN.test(line);
      const kept = failed && (!own || left > 0);
      if (own && kept) {
        gap();
        keepComments(indent);
        keep(raw);
      } else {
        forget();
        if (own) dropped++;
      }
      const counted = failed && !kept;
      if (counted) unnamed++;
      opener = { line: `${indent}  ---`, indent, keep: kept, counted };
    } else if (COMMENT.test(line)) {
      comments.push({ line: raw, own });
      if (comments.length > COMMENT_LINES && comments.shift()?.own) earlier++;
    } else {
      forget();
      if (own && left > 0 && TOP_PASS.test(line)) {
        gap();
        keep(raw);
      } else if (own) {
        dropped++;
      }
    }
  }
  if (block !== undefined) {
    gap(block.keep ? `${block.indent}  ` : '');
  } else {
    // A failing test may follow in what the caller reads next.
    gap();
    keepComments(/^ */.exec(comments[0]?.line ?? '')?.[0] ?? '');
  }
  return { lines: out, unnamed };
}
