/**
 * KC-001, issue #122. The list of checks. CI runs each one through
 * `scripts/kc verify --only <id>`, so a local `scripts/kc verify` runs exactly what CI runs.
 *
 * A command's output goes to a log file, and only what failed is printed, unless the caller asks
 * for all of it. A passing run of the unit suite alone prints about 500 KB.
 *
 * Purity: I/O. Starts child processes, reads tracked files, reads the clock and writes log files.
 * No network.
 */
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  statSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { failureExcerpt } from './excerpt.ts';
import { git } from './git.ts';
import {
  type Finding,
  type SourceFile,
  scanCredentials,
  scanModelCalls,
  scanWorkflows,
} from './policy.ts';

export type Status = 'passed' | 'failed' | 'not_run' | 'not_applicable';

export interface CheckResult {
  id: string;
  status: Status;
  command: string;
  reason: string;
}

interface Check {
  id: string;
  /** `log` is where the output of a command goes. Undefined shows it as the command runs. */
  run: (root: string, log: string | undefined) => Omit<CheckResult, 'id'>;
  /** Left out by `--fast`. */
  slow?: true;
}

export interface RunOptions {
  /** A folder that gets one log per check. Undefined shows all output as each check runs. */
  logs: string | undefined;
  /** Report slow checks as not_run and do not start them. */
  fast: boolean;
}

/** How much of a failed command's output is printed. The log file holds the rest. */
const EXCERPT_LINES = 80;

/**
 * How much of a log is read to find what failed. A larger log may not fit in one string, and
 * reading it would throw before the results are printed.
 */
const LOG_BYTES = 32 * 1024 * 1024;

/**
 * The text of a log. Of a log larger than `limit` bytes, the first quarter of the limit and the
 * rest from the end, with a line between them that says how much is missing.
 */
export function readLog(path: string, limit = LOG_BYTES): { text: string; leftOut: number } {
  const size = statSync(path).size;
  if (size <= limit) return { text: readFileSync(path, 'utf8'), leftOut: 0 };
  const start = Buffer.alloc(Math.floor(limit / 4));
  const end = Buffer.alloc(limit - start.length);
  const fd = openSync(path, 'r');
  try {
    const first = start.subarray(0, readSync(fd, start, 0, start.length, 0));
    const last = end.subarray(0, readSync(fd, end, 0, end.length, size - end.length));
    const leftOut = size - first.length - last.length;
    return { text: `${first}\n(${leftOut} bytes of the log left out)\n${last}`, leftOut };
  } finally {
    closeSync(fd);
  }
}

/** What to print about a failed command: the lines worth reading, and where the rest is. */
function failureReport(log: string, drop: RegExp | undefined): string {
  try {
    const { text, leftOut } = readLog(log);
    const excerpt = failureExcerpt(text, { maxLines: EXCERPT_LINES, drop });
    const note = leftOut > 0 ? `${leftOut} bytes in the middle of the log were not read.\n` : '';
    return `${excerpt}\n${note}Full output: ${log}\n`;
  } catch (error) {
    return `Could not read the output (${error instanceof Error ? error.message : error}).\nFull output: ${log}\n`;
  }
}

/** A file and not a pipe: the output can be large, and a process left behind keeps a pipe open. */
function openLog(log: string | undefined): number | undefined {
  if (log === undefined) return undefined;
  try {
    mkdirSync(dirname(log), { recursive: true });
    return openSync(log, 'w');
  } catch {
    return undefined;
  }
}

/**
 * Runs a command. With a log, nothing the command writes is printed unless it fails, and then only
 * the failing tests, or the start and the end of the output less the lines `drop` matches.
 */
export function runCommand(
  root: string,
  command: string,
  args: string[],
  log?: string,
  drop?: RegExp,
): Omit<CheckResult, 'id'> {
  const shown = [command, ...args].join(' ');
  const fd = openLog(log);
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: fd === undefined ? 'inherit' : ['inherit', fd, fd],
  });
  if (fd !== undefined) closeSync(fd);
  if (result.error) {
    return { status: 'failed', command: shown, reason: `could not start: ${result.error.message}` };
  }
  if (result.status === 0) return { status: 'passed', command: shown, reason: 'exit code 0' };
  if (fd !== undefined && log !== undefined) process.stderr.write(failureReport(log, drop));
  return {
    status: 'failed',
    command: shown,
    reason: `exit code ${result.status ?? result.signal}`,
  };
}

/** Tracked files, plus new files that are not ignored, so problems show up before a commit. */
export function repositoryFiles(root: string): SourceFile[] | undefined {
  const listed = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root);
  if (listed === undefined) return undefined;
  return [...new Set(listed.split('\0'))].flatMap((path) => {
    const full = join(root, path);
    const stat = path === '' ? undefined : lstatSync(full, { throwIfNoEntry: false });
    // A link is read as the path it points to, as git stores it. Following it could leave the repo.
    if (stat?.isSymbolicLink()) return [{ path, text: readlinkSync(full) }];
    // Deleted files and nested repositories have no text here.
    return stat?.isFile() ? [{ path, text: readFileSync(full, 'utf8') }] : [];
  });
}

function scanCheck(id: string, scanner: (files: SourceFile[]) => Finding[]): Check {
  return {
    id,
    run: (root) => {
      const command = `scripts/kc verify --only ${id}`;
      const files = repositoryFiles(root);
      if (!files || files.length === 0) {
        return { status: 'failed', command, reason: 'could not list the repository files' };
      }
      const findings = scanner(files);
      for (const f of findings) process.stderr.write(`${f.path}:${f.line}: ${f.message}\n`);
      return findings.length === 0
        ? { status: 'passed', command, reason: `${files.length} files scanned` }
        : { status: 'failed', command, reason: `${findings.length} findings` };
    },
  };
}

/**
 * Checks another lane supplies. A package opts in by defining the npm script. Until one does, the
 * check reports not_run.
 */
function packageScriptCheck(id: string, script: string, owner: string): Check {
  return {
    id,
    run: (root, log) => {
      const packages = join(root, 'packages');
      const names = existsSync(packages) ? readdirSync(packages) : [];
      const withScript = names.filter((name) => {
        const manifest = join(packages, name, 'package.json');
        if (!existsSync(manifest)) return false;
        const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as {
          scripts?: Record<string, string>;
        };
        return parsed.scripts?.[script] !== undefined;
      });
      if (withScript.length === 0) {
        return {
          status: 'not_run',
          command: `npm run ${script}`,
          reason: `no package defines a \`${script}\` script yet (${owner})`,
        };
      }
      const workspaces = withScript.flatMap((name) => ['-w', `packages/${name}`]);
      return runCommand(root, 'npm', ['run', script, ...workspaces], log);
    },
  };
}

function pendingCheck(id: string, command: string, reason: string): Check {
  return { id, run: () => ({ status: 'not_run', command, reason }) };
}

export const BENCH_PENDING = 'there is no server to measure yet (KC-115)';

export const CHECKS: readonly Check[] = [
  { id: 'lint', run: (root, log) => runCommand(root, 'npm', ['run', '--silent', 'lint'], log) },
  {
    id: 'typecheck',
    run: (root, log) => runCommand(root, 'npm', ['run', '--silent', 'typecheck'], log),
  },
  { id: 'unit', run: (root, log) => runCommand(root, 'npm', ['test', '--silent'], log) },
  scanCheck('no-credentials', scanCredentials),
  scanCheck('no-model-calls', scanModelCalls),
  scanCheck('workflow-rules', scanWorkflows),
  packageScriptCheck('adapter-fixture', 'test:fixtures', 'Clients lane, M3'),
  packageScriptCheck('scenario', 'test:scenarios', 'Clients lane, packages/evals'),
  {
    id: 'mutants',
    slow: true,
    // A mutant that was killed is the expected result, and there are hundreds of them.
    run: (root, log) => runCommand(root, 'scripts/kc', ['mutants'], log, /^killed /),
  },
  pendingCheck('latency', 'scripts/kc bench', BENCH_PENDING),
];

export const FAST_SKIPPED = 'left out by --fast. CI and `scripts/kc verify` run it';

export function runChecks(
  root: string,
  only: readonly string[],
  options: RunOptions = { logs: undefined, fast: false },
): CheckResult[] {
  return CHECKS.filter((c) => only.length === 0 || only.includes(c.id)).map((check) => {
    if (options.fast && check.slow) {
      const command = `scripts/kc verify --only ${check.id}`;
      return { id: check.id, status: 'not_run' as const, command, reason: FAST_SKIPPED };
    }
    const log = options.logs === undefined ? undefined : join(options.logs, `${check.id}.log`);
    process.stderr.write(log === undefined ? `\n== ${check.id}\n` : `== ${check.id}\n`);
    const started = Date.now();
    const result = { id: check.id, ...check.run(root, log) };
    if (log !== undefined) {
      const seconds = Math.round((Date.now() - started) / 1000);
      process.stderr.write(`   ${result.status} in ${seconds} s\n`);
    }
    return result;
  });
}
