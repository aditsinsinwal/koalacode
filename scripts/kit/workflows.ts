/**
 * KC-001, KC-109. Workflow rules (BRIEF §12), re-exported by policy.ts.
 *
 * Purity: pure. Takes file contents and returns findings.
 * Reads: only its arguments.
 *
 * Workflows are read line by line, not with a YAML parser. What can't be read that way is reported.
 */
import type { Finding, SourceFile } from './policy.ts';

type Report = (line: number, message: string) => void;

interface Line {
  number: number;
  /** Without its indentation and comment. */
  code: string;
  indent: number;
}

/** A top-level key with the lines below it. */
interface Section {
  key: string;
  value: string;
  line: number;
  body: Line[];
}

/** `key:` or `key: value`, where the key may be quoted. */
const KEY = /^(["']?)([\w-]+)\1\s*:(?:\s+(.*))?$/;
/** `uses` as a key anywhere in a line, with its value if that is on the same line. */
const USES = /(?:^|[\s{,[])(["']?)uses\1\s*:\s*(?:"([^"]*)"|'([^']*)'|(\S+))?/g;

const UNREADABLE = 'is written in a way this check cannot read';

/** BRIEF §12: rules every GitHub Actions workflow follows. */
export function scanWorkflows(files: readonly SourceFile[]): Finding[] {
  const findings: Finding[] = [];
  for (const { path, text } of files) {
    if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) continue;
    const report: Report = (line, message) => findings.push({ path, line, message });
    const lines = readLines(text);
    const sections = readSections(lines, report);
    checkHeader(text, report);
    checkTopLevel(text, sections, report);
    for (const line of lines) checkLine(line, report);
    checkJobs(sections, report);
  }
  return findings;
}

/** The lines that hold more than a comment. */
function readLines(text: string): Line[] {
  return text
    .split('\n')
    .map((content, index) => {
      const code = withoutComment(content).trimEnd();
      const indent = code.search(/[^ ]/);
      return { number: index + 1, code: code.slice(Math.max(indent, 0)), indent };
    })
    .filter((line) => line.code !== '');
}

/** A `#` after an open quote is kept: it may be text, and code after it must not be missed. */
function withoutComment(content: string): string {
  let single = false;
  let double = false;
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    if (c === "'") single = !single;
    else if (c === '"') double = !double;
    else if (c === '#' && !single && !double && /^\s?$/.test(content[i - 1] ?? '')) {
      return content.slice(0, i);
    }
  }
  return content;
}

function readSections(lines: Line[], report: Report): Section[] {
  const sections: Section[] = [];
  for (const line of lines) {
    const section = sections.at(-1);
    // A list may stand at the same indentation as its key.
    if (section && (line.indent > 0 || line.code.startsWith('- '))) {
      section.body.push(line);
      continue;
    }
    const key = line.indent === 0 ? KEY.exec(line.code) : null;
    if (!key) report(line.number, UNREADABLE);
    sections.push({ key: key?.[2] ?? '', value: key?.[3] ?? '', line: line.number, body: [] });
  }
  return sections;
}

function checkHeader(text: string, report: Report): void {
  const lines = text.split('\n');
  const firstCode = lines.findIndex((l) => l.trim() !== '' && !l.startsWith('#'));
  const header = lines.slice(0, firstCode === -1 ? lines.length : firstCode).join('\n');
  if (!/KC-\d{3}/.test(header)) report(1, 'header comment does not name its task');
  if (!/network/i.test(header)) report(1, 'header comment does not list network use');
}

function checkTopLevel(text: string, sections: Section[], report: Report): void {
  // The pattern asks for the plain form. The lines show what follows a blank line or a comment.
  const permissions = sections.filter((s) => s.key === 'permissions').flatMap((s) => s.body);
  const plain = /^permissions:\n {2}contents: read\n(?! )/m.test(text);
  if (!plain || permissions.length !== 1) {
    report(1, 'needs a top-level `permissions:` with only `contents: read`');
  }
  if (!/^concurrency:\n(?: {2}.*\n)* {2}cancel-in-progress: true$/m.test(text)) {
    report(1, 'needs top-level `concurrency` with `cancel-in-progress: true`');
  }
}

function checkLine({ number, code, indent }: Line, report: Report): void {
  const flowAt = code.search(/[{[]/);
  for (const match of code.matchAll(USES)) {
    const inFlow = flowAt !== -1 && match.index >= flowAt;
    const bare = inFlow ? match[4]?.replace(/[\]},]{1,20}$/, '') : match[4];
    const action = match[2] ?? match[3] ?? bare;
    if (action === undefined) report(number, `\`uses\` ${UNREADABLE}`);
    else if (!action.startsWith('./') && !/@[0-9a-f]{40}$/.test(action)) {
      report(number, `\`${action}\` is not pinned to a commit SHA`);
    }
  }
  // A key on a line of its own, with the value on the next.
  if (/^(?:- +)*\?(?: |$)/.test(code)) report(number, UNREADABLE);
  if (/\bsecrets\b/i.test(code)) report(number, 'uses a secret');
  if (indent > 0 && /^\s*(?:- +)*["']?permissions["']?\s*:/.test(code)) {
    report(number, 'a job changes `permissions`');
  }
}

/** Jobs are read at any even indentation: the keys of a job stand twice as far in as its id. */
function checkJobs(sections: Section[], report: Report): void {
  const at = sections.findIndex((s) => s.key === 'jobs');
  const jobs = sections[at];
  const first = jobs?.body[0];
  if (!jobs || !first || jobs.value !== '' || first.indent < 2) {
    report(jobs?.line ?? 1, `\`jobs\` is missing or ${UNREADABLE}`);
  }
  const next = sections[at + 1];
  if (jobs && next) report(next.line, '`jobs` must be the last top-level key');
  if (!jobs || !first) return;

  let job: { name: string; line: number; timeout: boolean; empty: boolean } | undefined;
  const closeJob = () => {
    if (job && !job.timeout) report(job.line, `job \`${job.name}\` has no \`timeout-minutes\``);
    job = undefined;
  };
  for (const { number, code, indent } of jobs.body) {
    if (indent <= first.indent) {
      closeJob();
      const key = indent === first.indent ? KEY.exec(code) : null;
      if (key && !key[3]) {
        job = { name: key[2] as string, line: number, timeout: false, empty: true };
      } else {
        report(number, `a job ${UNREADABLE}`);
      }
    } else if (job) {
      const isKey = indent === first.indent * 2;
      if (job.empty && !isKey) report(number, `the indentation of \`${job.name}\` ${UNREADABLE}`);
      if (isKey && /^timeout-minutes:\s*\d+/.test(code)) job.timeout = true;
      job.empty = false;
    }
  }
  closeJob();
}
