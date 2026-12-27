/**
 * KC-001. Entry point of `scripts/kc`.
 *
 * Purity: I/O. Runs local commands, reads the clock, writes records and git config. No network.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { benchTable, isGood } from './bench-report.ts';
import { CHECKS, type CheckResult, runChecks } from './checks.ts';
import { git } from './git.ts';
import { mutants } from './mutants.ts';
import { checkTable, renderHandoff, renderRecord } from './report.ts';

const HOOKS_DIR = 'scripts/git-hooks';
const USAGE = `Usage: scripts/kc <command>

  doctor                       check this clone's setup
  install-hooks                switch on the git guard hooks for this clone
  verify [--only <check>]...   run the checks CI runs
  record <KC-nnn> [--verifier <name>] [--evidence <file>] [--findings <file>] [--stdout]
                               verify a clean tree and write docs/verification/KC-nnn.md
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

function verify(only: string[]): CheckResult[] {
  const unknown = only.filter((id) => !CHECKS.some((c) => c.id === id));
  if (unknown.length > 0) fail(`unknown check: ${unknown.join(', ')}\n\n${USAGE}`);
  const clean = isClean();
  const sha = headSha();
  const results = runChecks(root as string, only);
  const path = lastVerifyPath();
  if (path && only.length === 0) {
    writeFileSync(path, JSON.stringify({ sha, clean: clean && isClean(), results }));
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
    },
  });
  const task = positionals[0];
  if (!task || !/^KC-\d{3}$/.test(task)) fail('record needs a task id such as KC-001.');
  if (!isClean())
    fail('the working tree is not clean. Commit first, so the record names a commit.');
  const evidence = readOptional(values.evidence);
  const findings = readOptional(values.findings);
  const sha = headSha();
  const results = verify([]);
  if (!isClean()) fail('the checks changed the working tree, so no record was written.');
  const text = renderRecord({
    task,
    sha,
    date: new Date().toISOString(),
    platform: `${process.platform} ${process.arch}, Node ${process.versions.node}`,
    verifier: values.verifier,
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
  const path = lastVerifyPath();
  let results: CheckResult[] | undefined;
  if (path && existsSync(path)) {
    const last = JSON.parse(readFileSync(path, 'utf8')) as {
      sha: string;
      clean: boolean;
      results: CheckResult[];
    };
    if (last.sha === sha && last.clean) results = last.results;
  }
  const lines = (args: string[]) => (git(args, root as string) ?? '').split('\n').filter(Boolean);
  process.stdout.write(
    renderHandoff({
      task: /KC-\d{3}/.exec(git(['branch', '--show-current'], root as string) ?? '')?.[0],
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
    return isGood(rows) ? 0 : 1;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`kc: the bench could not run: ${reason}\n`);
    return 1;
  }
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
    const { values } = parseArgs({ args, options: { only: { type: 'string', multiple: true } } });
    const results = verify(values.only ?? []);
    process.stdout.write(`\n${checkTable(results)}\n`);
    if (failed(results)) process.exitCode = 1;
    break;
  }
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
