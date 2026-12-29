/**
 * KC-001, KC-115, issue #122. Entry point of `scripts/kc`.
 *
 * Purity: I/O. Runs local commands, reads the clock, writes records, logs and git config. No
 * network.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { benchTable, missedNote, succeedsOn } from './bench-report.ts';
import { CHECKS, type CheckResult, readLog, runChecks, runCommand } from './checks.ts';
import { testSummary, topLevelPasses } from './excerpt.ts';
import { renderNext, TASK_ID } from './flow.ts';
import { git } from './git.ts';
import { mutants } from './mutants.ts';
import { checkTable, renderHandoff, renderRecord } from './report.ts';

const HOOKS_DIR = 'scripts/git-hooks';
const USAGE = `Usage: scripts/kc <command>

  doctor                       check this clone's setup
  install-hooks                switch on the git guard hooks for this clone
  next                         where this branch stands, and the next step
  test [<file or folder>]...   run test files and print only what failed
  verify [--fast] [--only <check>]... [--verbose]
                               run the checks CI runs and print only what failed
                               --fast leaves out mutants and latency; --verbose prints
                               all output
  record <task> [--verifier <name>] [--evidence <file>] [--findings <file>] [--stdout] [--fresh]
                               verify a clean tree and write docs/verification/<task>.md
                               <task> is KC-nnn or issue-N; a full verify of this commit is
                               reused unless --fresh is given
  handoff                      draft a pull request body for this branch
  mutants [--only <pattern>]... [--list] [--json]
                               break each gate and expect a test to fail
  bench                        measure how long the hooks wait, over loopback

Checks: ${CHECKS.map((c) => c.id).join(', ')}
`;

function fail(message: string): never {
  process.stderr.write(`kc: ${message}\n`);
  process.exit(1);
}

const root = git(['rev-parse', '--show-toplevel'], import.meta.dirname);
if (!root) fail('this is not inside a git repository.');

const isClean = () => git(['status', '--porcelain'], root) === '';
const headSha = () => git(['rev-parse', 'HEAD'], root) ?? 'unknown';

/** Kept in the git directory, so it is per worktree and never committed. */
const lastVerifyPath = () => {
  const path = git(['rev-parse', '--git-path', 'kc-last-verify.json'], root);
  return path === undefined ? undefined : resolve(root, path);
};

/** One log per check, in the git directory like the last result. */
const logsDir = () => {
  const path = git(['rev-parse', '--git-path', 'kc-logs'], root);
  return path === undefined ? undefined : resolve(root, path);
};

interface LastVerify {
  sha: string;
  clean: boolean;
  /** False when `--fast` left a check out. */
  full: boolean;
  at: string | undefined;
  results: CheckResult[];
}

function lastVerify(): LastVerify | undefined {
  const path = lastVerifyPath();
  if (!path || !existsSync(path)) return undefined;
  try {
    const last = JSON.parse(readFileSync(path, 'utf8')) as Partial<LastVerify>;
    if (typeof last.sha !== 'string' || !Array.isArray(last.results)) return undefined;
    // A file written before `--fast` existed has no `full`, and every run was a full one.
    return {
      sha: last.sha,
      clean: last.clean === true,
      full: last.full !== false,
      at: typeof last.at === 'string' ? last.at : undefined,
      results: last.results,
    };
  } catch {
    return undefined;
  }
}

/** The last result, if it is for this commit and the tree was clean then and is clean now. */
function verifiedHere(): LastVerify | undefined {
  const last = lastVerify();
  return last && last.sha === headSha() && last.clean && isClean() ? last : undefined;
}

interface VerifyOptions {
  fast: boolean;
  verbose: boolean;
}

function verify(only: string[], options: VerifyOptions): CheckResult[] {
  const unknown = only.filter((id) => !CHECKS.some((c) => c.id === id));
  if (unknown.length > 0) fail(`unknown check: ${unknown.join(', ')}\n\n${USAGE}`);
  if (options.fast && only.length > 0) {
    fail('--fast runs every check but the slow ones. Use it without --only.');
  }
  const clean = isClean();
  const sha = headSha();
  const results = runChecks(root as string, only, {
    logs: options.verbose ? undefined : logsDir(),
    fast: options.fast,
  });
  const path = lastVerifyPath();
  if (path && only.length === 0) {
    const last: LastVerify = {
      sha,
      clean: clean && isClean(),
      full: !options.fast,
      at: new Date().toISOString(),
      results,
    };
    writeFileSync(path, JSON.stringify(last));
  }
  return results;
}

const failed = (results: CheckResult[]) => results.some((r) => r.status === 'failed');

function installHooks(): void {
  const current = git(['config', '--get', 'core.hooksPath'], root as string);
  if (current && current !== HOOKS_DIR) {
    fail(`core.hooksPath is already set to ${current}. Unset it yourself, then run this again.`);
  }
  if (git(['config', 'core.hooksPath', HOOKS_DIR], root as string) === undefined) {
    fail('could not write core.hooksPath.');
  }
  process.stdout.write(`Git guards are on for this clone and its worktrees (${HOOKS_DIR}).\n`);
}

function doctor(): void {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  const problems: Array<[name: string, ok: boolean, fix: string]> = [
    [
      `Node ${process.versions.node}`,
      major > 22 || (major === 22 && minor >= 18),
      'Install Node 22 LTS, 22.18 or later.',
    ],
    ['dependencies installed', existsSync(join(root as string, 'node_modules')), 'Run `npm ci`.'],
    [
      'git guard hooks on',
      git(['config', '--get', 'core.hooksPath'], root as string) === HOOKS_DIR,
      'Run `scripts/kc install-hooks`.',
    ],
    [
      'not on main',
      git(['branch', '--show-current'], root as string) !== 'main',
      'Work on a `<lane>/KC-nnn-short-name` branch.',
    ],
  ];
  for (const [name, ok, fix] of problems) {
    process.stdout.write(ok ? `ok       ${name}\n` : `problem  ${name}: ${fix}\n`);
  }
  if (problems.some(([, ok]) => !ok)) process.exitCode = 1;
}

const readOptional = (path: string | undefined) => {
  if (path === undefined) return undefined;
  if (!existsSync(path)) fail(`no such file: ${path}`);
  return readFileSync(path, 'utf8');
};

function record(args: string[]): void {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      verifier: { type: 'string' },
      evidence: { type: 'string' },
      findings: { type: 'string' },
      stdout: { type: 'boolean' },
      fresh: { type: 'boolean' },
    },
  });
  const task = positionals[0];
  if (!task || !new RegExp(`^(${TASK_ID.source})$`).test(task)) {
    fail('record needs a task id such as KC-001 or issue-12.');
  }
  if (!isClean())
    fail('the working tree is not clean. Commit first, so the record names a commit.');
  const evidence = readOptional(values.evidence);
  const findings = readOptional(values.findings);
  const sha = headSha();
  // A record always rests on every check for exactly this commit. Running them twice adds nothing.
  const earlier = values.fresh ? undefined : verifiedHere();
  const reused = earlier?.full ? earlier : undefined;
  if (reused) {
    process.stderr.write(
      `Using the full verify of this commit from ${reused.at ?? 'an earlier run'}. --fresh runs it again.\n`,
    );
  }
  const results = reused?.results ?? verify([], { fast: false, verbose: false });
  if (!isClean()) fail('the checks changed the working tree, so no record was written.');
  const text = renderRecord({
    task,
    sha,
    date: new Date().toISOString(),
    platform: `${process.platform} ${process.arch}, Node ${process.versions.node}`,
    verifier: values.verifier,
    checksRunAt: reused ? (reused.at ?? 'at an unknown time') : undefined,
    results,
    evidence,
    findings,
  });
  if (values.stdout) {
    process.stdout.write(text);
  } else {
    const path = join(root as string, 'docs/verification', `${task}.md`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    process.stdout.write(`Wrote ${path}\n`);
  }
  if (failed(results)) process.exitCode = 1;
}

function handoff(): void {
  const sha = headSha();
  const last = lastVerify();
  const results = last && last.sha === sha && last.clean ? last.results : undefined;
  const lines = (args: string[]) => (git(args, root as string) ?? '').split('\n').filter(Boolean);
  process.stdout.write(
    renderHandoff({
      task: TASK_ID.exec(git(['branch', '--show-current'], root as string) ?? '')?.[0],
      sha,
      commits: lines(['log', '--format=%s', '--reverse', 'origin/main..HEAD']),
      files: lines(['diff', '--name-only', 'origin/main...HEAD']),
      results,
      checkIds: CHECKS.map((c) => c.id),
    }),
  );
}

/** Loaded only here, because it needs the packages and every other command works without them. */
async function runBench(): Promise<number> {
  try {
    const { bench } = await import('./bench.ts');
    const rows = await bench();
    const platform = `${process.platform} ${process.arch}`;
    process.stdout.write(`${benchTable(rows, { platform, node: process.versions.node })}\n`);
    process.stdout.write(missedNote(process.platform, rows));
    return succeedsOn(process.platform, rows) ? 0 : 1;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`kc: the bench could not run: ${reason}\n`);
    return 1;
  }
}

/** Runs the given test files, or the whole unit suite, and prints the totals and what failed. */
function runTests(args: string[]): void {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  const files = positionals.map((given) => {
    if (/[*?[\]{}]/.test(given)) return given;
    const stat = statSync(resolve(given), { throwIfNoEntry: false });
    if (!stat) fail(`no such test file or folder: ${given}`);
    const path = relative(root as string, resolve(given)) || '.';
    if (path.startsWith('..')) fail(`${given} is outside this repository.`);
    return stat.isDirectory() ? `${path}/**/*.test.ts` : path;
  });
  const [program, ...rest] =
    files.length === 0
      ? ['npm', 'test', '--silent']
      : ['node', '--import', './scripts/test-setup/no-network.mjs', '--test', ...files];
  const folder = logsDir();
  if (!folder) fail('could not find the git directory for the test log.');
  const log = join(folder, 'test.log');
  const result = runCommand(root as string, program as string, rest, log);
  const output = existsSync(log) ? readLog(log).text : '';
  const summary = testSummary(output);
  const totals = summary
    ? `${summary.tests} tests, ${summary.pass} passed, ${summary.fail} failed, ${summary.skipped} skipped`
    : 'no test totals in the output';
  if (result.status === 'passed' && (summary?.tests ?? 0) === 0) {
    fail(`no tests ran: ${result.command}\nFull output: ${log}`);
  }
  // Node counts a test file that registered no test as one passing test, named after the file.
  // A test that passed under the path of a test file is read as that file.
  const empty = topLevelPasses(output).filter(
    (name) =>
      /\.test\.ts$/.test(name) &&
      statSync(join(root as string, name), { throwIfNoEntry: false })?.isFile(),
  );
  if (empty.length > 0) process.stdout.write(`no tests in: ${empty.join(', ')}\n`);
  const status = empty.length > 0 ? 'failed' : result.status;
  process.stdout.write(`${status}: ${totals} (${result.command})\n`);
  if (status !== 'passed') process.exitCode = 1;
}

function next(): void {
  const branch = git(['branch', '--show-current'], root as string) || undefined;
  const counts = git(['rev-list', '--left-right', '--count', 'origin/main...HEAD'], root as string)
    ?.split(/\s+/)
    .map(Number);
  const dirty = !isClean();
  const here = dirty ? undefined : verifiedHere();
  const failedChecks = here?.results.filter((r) => r.status === 'failed').map((r) => r.id) ?? [];
  // A new branch often tracks `origin/main`. That is where it started, not where it was pushed.
  const upstream = git(['rev-parse', '--abbrev-ref', '@{upstream}'], root as string);
  const tracked = upstream === undefined || upstream === 'origin/main' ? undefined : upstream;
  process.stdout.write(
    renderNext({
      branch,
      task: TASK_ID.exec(branch ?? '')?.[0],
      dirty,
      behind: counts?.[0],
      ahead: counts?.[1],
      verify: !here ? 'none' : failedChecks.length > 0 ? 'failed' : here.full ? 'full' : 'fast',
      failedChecks,
      pushed:
        tracked === undefined
          ? undefined
          : git(['rev-parse', tracked], root as string) === headSha(),
    }),
  );
}

const [command, ...args] = process.argv.slice(2);
switch (command) {
  case 'doctor':
    doctor();
    break;
  case 'install-hooks':
    installHooks();
    break;
  case 'verify': {
    const { values } = parseArgs({
      args,
      options: {
        only: { type: 'string', multiple: true },
        fast: { type: 'boolean' },
        verbose: { type: 'boolean' },
      },
    });
    const results = verify(values.only ?? [], {
      fast: values.fast === true,
      verbose: values.verbose === true,
    });
    process.stdout.write(`\n${checkTable(results)}\n`);
    if (failed(results)) process.exitCode = 1;
    break;
  }
  case 'test':
    runTests(args);
    break;
  case 'next':
    next();
    break;
  case 'record':
    record(args);
    break;
  case 'handoff':
    handoff();
    break;
  case 'mutants':
    process.exitCode = await mutants(root, args);
    break;
  case 'bench':
    process.exitCode = await runBench();
    break;
  case 'help':
  case '--help':
  case undefined:
    process.stdout.write(USAGE);
    break;
  default:
    fail(`unknown command: ${command}\n\n${USAGE}`);
}
