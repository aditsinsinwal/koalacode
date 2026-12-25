/**
 * KC-001. The list of checks. CI runs each one through `scripts/kc verify --only <id>`, so a
 * local `scripts/kc verify` runs exactly what CI runs.
 *
 * Purity: I/O. Starts child processes and reads tracked files. No network.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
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
  run: (root: string) => Omit<CheckResult, 'id'>;
}

function runCommand(root: string, command: string, args: string[]): Omit<CheckResult, 'id'> {
  const shown = [command, ...args].join(' ');
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) {
    return { status: 'failed', command: shown, reason: `could not start: ${result.error.message}` };
  }
  return result.status === 0
    ? { status: 'passed', command: shown, reason: 'exit code 0' }
    : { status: 'failed', command: shown, reason: `exit code ${result.status ?? result.signal}` };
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
    run: (root) => {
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
      return runCommand(root, 'npm', ['run', script, ...workspaces]);
    },
  };
}

function pendingCheck(id: string, command: string, reason: string): Check {
  return { id, run: () => ({ status: 'not_run', command, reason }) };
}

export const MUTANTS_PENDING = 'mutants arrive with the gates they break (KC-123)';
export const BENCH_PENDING = 'there is no server to measure yet (KC-115)';

export const CHECKS: readonly Check[] = [
  { id: 'lint', run: (root) => runCommand(root, 'npm', ['run', '--silent', 'lint']) },
  { id: 'typecheck', run: (root) => runCommand(root, 'npm', ['run', '--silent', 'typecheck']) },
  { id: 'unit', run: (root) => runCommand(root, 'npm', ['test', '--silent']) },
  scanCheck('no-credentials', scanCredentials),
  scanCheck('no-model-calls', scanModelCalls),
  scanCheck('workflow-rules', scanWorkflows),
  packageScriptCheck('adapter-fixture', 'test:fixtures', 'Clients lane, M3'),
  packageScriptCheck('scenario', 'test:scenarios', 'Clients lane, packages/evals'),
  pendingCheck('mutants', 'scripts/kc mutants', MUTANTS_PENDING),
  pendingCheck('latency', 'scripts/kc bench', BENCH_PENDING),
];

export function runChecks(root: string, only: readonly string[]): CheckResult[] {
  return CHECKS.filter((c) => only.length === 0 || only.includes(c.id)).map((check) => {
    process.stderr.write(`\n== ${check.id}\n`);
    return { id: check.id, ...check.run(root) };
  });
}
