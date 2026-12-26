/**
 * KC-123. I/O. Reads repository files, writes disposable copies and runs local tests offline.
 */
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { git } from './git.ts';

export interface Mutant {
  id: string;
  gate: string;
  file: string;
  search: string;
  replacement: string;
  description: string;
  test: string;
}

const pending = [
  ['no lease', 'KC-103'],
  ['stale fence', 'KC-103'],
  ['protected path', 'KC-103'],
  ['approval required', 'KC-103'],
  ['self-approval', 'KC-105'],
  ['channel filter on each read path', 'KC-104'],
  ['caps', 'KC-107'],
  ['brief', 'KC-106'],
  ['UPDATE or DELETE on events', 'KC-110'],
].map(([gate, task]) => ({
  gate,
  task,
  result: 'pending',
  ...(task === 'KC-103' ? { area: 'leases and arbiter' } : {}),
}));

type Result = 'killed' | 'survived' | 'timeout' | 'error';
type Outcome = { result: Result; reason?: string };
class RunnerError extends Error {}

// A detached group lets a timeout or Ctrl-C stop the test and its descendants together.
function run(cwd: string, command: string, args: string[], ms: number) {
  return new Promise<{ code: number | null; output: string; timedOut: boolean }>((done, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, npm_config_offline: 'true' };
    delete env['NODE_TEST_CONTEXT'];
    const child = spawn(command, args, {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output = (output + chunk).slice(-128);
    });
    let timedOut = false;
    let interrupted = false;
    const stop = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* Already exited. */
        }
      }
    };
    const interrupt = () => {
      interrupted = true;
      stop();
    };
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, ms);
    child.on('error', () => reject(new Error('could not start tests')));
    child.once('close', (code) => {
      clearTimeout(timer);
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
      if (interrupted) reject(new RunnerError('interrupted'));
      else done({ code, output, timedOut });
    });
  });
}

async function attempt(root: string, files: string[], m: Mutant, ms: number): Promise<Outcome> {
  const copy = mkdtempSync(join(tmpdir(), 'kc-mutant-'));
  try {
    // Copy regular files only. No links, Git state, ignored files or shared workspace modules.
    for (const file of files) {
      const source = join(root, file);
      if (
        !lstatSync(source, { throwIfNoEntry: false })?.isFile() ||
        realpathSync(source) !== source
      )
        continue;
      const target = join(copy, file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
    }
    if (!files.includes(m.file) || !files.includes(m.test))
      return { result: 'error', reason: 'missing source or test' };
    const path = join(copy, m.file);
    const text = readFileSync(path, 'utf8');
    const index = text.indexOf(m.search);
    if (!m.search || index < 0 || index !== text.lastIndexOf(m.search))
      return { result: 'error', reason: index < 0 ? 'search missing' : 'search not unique' };
    writeFileSync(
      path,
      text.replace(m.search, () => m.replacement),
    );
    const { code, output, timedOut } = await run(
      copy,
      process.execPath,
      [
        '--import',
        './scripts/test-setup/no-network.mjs',
        '--test',
        '--experimental-test-isolation=none',
        '--test-reporter',
        resolve(import.meta.dirname, 'mutant-reporter.ts'),
        m.test,
      ],
      ms,
    );
    if (timedOut) return { result: 'timeout' };
    if (code === 1 && output === 'failed') return { result: 'killed' };
    if (code === 0 && output === 'passed') return { result: 'survived' };
    return { result: 'error', reason: 'test runner failed or ran no tests' };
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

export async function runMutants(
  root: string,
  catalogue: readonly Mutant[],
  args: string[],
  timeout = 15000,
) {
  const { values } = parseArgs({
    args,
    options: {
      only: { type: 'string', multiple: true },
      list: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });
  const patterns = values.only ?? [];
  if (new Set(catalogue.map((m) => m.id)).size !== catalogue.length)
    throw new RunnerError('duplicate mutant id');
  const matches = (m: Mutant, p: string) =>
    p.length > 0 && (m.id.includes(p) || m.gate.includes(p));
  if (!catalogue.length || patterns.some((p) => !catalogue.some((m) => matches(m, p))))
    throw new RunnerError('no matching mutants');
  const selected = catalogue.filter((m) => !patterns.length || patterns.some((p) => matches(m, p)));
  if (values.list) return { catalogue: selected, pending };

  const baseline = await run(root, 'npm', ['test', '--silent'], 180000).catch((error) => {
    if (error instanceof RunnerError) throw error;
    throw new RunnerError('could not start baseline: npm test --silent');
  });
  if (baseline.timedOut) throw new RunnerError('baseline timed out: npm test --silent');
  if (baseline.code !== 0) throw new RunnerError('baseline failed: npm test --silent');
  const listed = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], root);
  if (!listed) throw new RunnerError('could not list repository files');
  const files = listed.split('\0').filter(Boolean);
  const results = [];
  const totals = { killed: 0, survived: 0, timeout: 0, error: 0 };
  for (const m of selected) {
    let outcome: Outcome;
    try {
      outcome = await attempt(realpathSync(root), files, m, timeout);
    } catch (error) {
      if (error instanceof RunnerError) throw error;
      outcome = { result: 'error', reason: 'could not copy, apply or run mutant' };
    }
    results.push({ id: m.id, gate: m.gate, ...outcome });
    totals[outcome.result]++;
  }
  return { baseline: 'passed', results, totals, pending };
}

export async function mutants(root: string, args: string[]): Promise<number> {
  const json = args.includes('--json');
  try {
    const { coreMutants } = await import('../../packages/core/mutants.ts');
    const report = await runMutants(root, coreMutants, args);
    if (json) console.log(JSON.stringify(report));
    else {
      if (report.catalogue) {
        for (const m of report.catalogue) console.log(m.id, m.gate, m.file, m.description);
      } else {
        console.log('baseline passed: npm test --silent');
        for (const m of report.results)
          console.log([m.result, m.id, m.gate, m.reason].filter(Boolean).join(' '));
        console.log(
          Object.entries(report.totals)
            .map(([key, n]) => `${key}=${n}`)
            .join(' '),
        );
      }
      for (const p of pending)
        console.log([p.result, p.gate, p.task, p.area].filter(Boolean).join(' '));
    }
    return report.results?.some((m) => m.result !== 'killed') ? 1 : 0;
  } catch (error) {
    const message =
      error instanceof RunnerError ? error.message : 'invalid arguments or unavailable catalogue';
    console.log(json ? JSON.stringify({ error: message }) : `error: ${message}`);
    return 1;
  }
}
