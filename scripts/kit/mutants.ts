/**
 * KC-123. KC-129. KC-135. Issue #140. I/O. Reads repository files, writes disposable copies and runs local tests offline.
 */
import { spawn } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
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

/** Gates whose code a later task brings. */
const pending: { gate: string; task: string; result: 'pending' }[] = [];

type Result = 'killed' | 'survived' | 'timeout' | 'error';
type Outcome = { result: Result; reason?: string };
class RunnerError extends Error {}

// A detached group lets a timeout or Ctrl-C stop the test and its descendants together.
function run(
  cwd: string,
  command: string,
  args: string[],
  ms: number,
  signal: AbortSignal,
  stdout: number | 'ignore' = 'ignore',
) {
  return new Promise<{ code: number | null; timedOut: boolean }>((done, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, npm_config_offline: 'true' };
    delete env['NODE_TEST_CONTEXT'];
    const child = spawn(command, args, {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', stdout, 'ignore'],
    });
    let timedOut = false;

    const stop = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* Already exited. */
        }
      }
    };
    signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, ms);
    child.on('error', () => reject(new Error('could not start tests')));
    child.once('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (signal.aborted) reject(new RunnerError('interrupted'));
      else done({ code, timedOut });
    });
  });
}

/** Lets packages in the copy import each other by name, as `npm ci` does. The links stay inside it. */
function linkPackages(copy: string, files: string[]) {
  for (const file of files) {
    const folder = /^packages\/[^/]+(?=\/package\.json$)/.exec(file)?.[0];
    if (folder === undefined || !existsSync(join(copy, file))) continue;
    const { name } = JSON.parse(readFileSync(join(copy, file), 'utf8'));
    const link = join(copy, 'node_modules', name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(join(copy, folder), link, 'dir');
  }
}

async function attempt(
  root: string,
  files: string[],
  m: Mutant,
  ms: number,
  signal: AbortSignal,
): Promise<Outcome> {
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
    linkPackages(copy, files);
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
    // Keep the verdict separate from anything the test writes to stdout.
    const verdict = join(copy, '.kc-verdict');
    const { code, timedOut } = await run(
      copy,
      process.execPath,
      [
        '--import',
        './scripts/test-setup/no-network.mjs',
        '--test',
        '--experimental-test-isolation=none',
        '--test-reporter',
        resolve(import.meta.dirname, 'mutant-reporter.ts'),
        '--test-reporter-destination',
        verdict,
        m.test,
      ],
      ms,
      signal,
    );
    if (timedOut) return { result: 'timeout' };
    const output = existsSync(verdict) ? readFileSync(verdict, 'utf8') : '';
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
  timeout = 60_000,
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

  // Keep signal handlers installed during copying and cleanup as well as test execution.
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const signal of signals) process.on(signal, interrupt);
  try {
    return await execute(root, selected, timeout, controller.signal);
  } finally {
    for (const signal of signals) process.off(signal, interrupt);
  }
}

/** The names of the tests that failed, from Node's TAP output. Never their output or errors. */
function failedTests(tap: string): string {
  const names = [...tap.matchAll(/^ *not ok \d+ - (.*)$/gm)]
    .map(([, name = '']) => name)
    .filter((name) => !/ # (?:TODO|SKIP)\b/.test(name))
    .map((name) => name.slice(0, 200));
  if (names.length === 0) return '';
  const more = names.length > 20 ? `\n  and ${names.length - 20} more` : '';
  return `\n${names
    .slice(0, 20)
    .map((name) => `  not ok ${name}`)
    .join('\n')}${more}`;
}

/** Milliseconds for all tests together. GitHub's macOS machines need about three minutes. */
const BASELINE_MS = 600_000;

async function checkBaseline(root: string, signal: AbortSignal) {
  const command = 'npm test --silent';
  // A file and not a pipe, because a process that a test leaves behind would keep a pipe open.
  const folder = mkdtempSync(join(tmpdir(), 'kc-baseline-'));
  const file = join(folder, 'tap');
  const stdout = openSync(file, 'w');
  try {
    const { code, timedOut } = await run(
      root,
      'npm',
      ['test', '--silent'],
      BASELINE_MS,
      signal,
      stdout,
    ).catch((error) => {
      if (error instanceof RunnerError) throw error;
      throw new RunnerError(`could not start baseline: ${command}`);
    });
    if (!timedOut && code === 0) return;
    const what = timedOut ? 'timed out' : 'failed';
    throw new RunnerError(`baseline ${what}: ${command}${failedTests(readFileSync(file, 'utf8'))}`);
  } finally {
    closeSync(stdout);
    rmSync(folder, { recursive: true, force: true });
  }
}

async function execute(root: string, selected: Mutant[], timeout: number, signal: AbortSignal) {
  await checkBaseline(root, signal);
  const listed = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], root);
  if (!listed) throw new RunnerError('could not list repository files');
  const files = listed.split('\0').filter(Boolean);
  const results = [];
  const totals = { killed: 0, survived: 0, timeout: 0, error: 0 };
  for (const m of selected) {
    let outcome: Outcome;
    try {
      outcome = await attempt(realpathSync(root), files, m, timeout, signal);
    } catch (error) {
      if (error instanceof RunnerError) throw error;
      outcome = { result: 'error', reason: 'could not copy, apply or run mutant' };
    }
    results.push({ id: m.id, gate: m.gate, ...outcome });
    totals[outcome.result]++;
  }
  return { baseline: 'passed', results, totals, pending };
}

export function exitCode(results: readonly Outcome[]): number {
  return results.some((m) => m.result !== 'killed') ? 1 : 0;
}

/** These always have one, so that a catalogue can't disappear unnoticed. */
const REQUIRED = ['adapter-claude-code', 'core', 'server'];

/** Every list that a package's `mutants.ts` exports. One that passes on another's counts it once. */
async function catalogue(): Promise<Mutant[]> {
  const packages = resolve(import.meta.dirname, '..', '..', 'packages');
  const found = new Set<Mutant>();
  for (const name of readdirSync(packages).sort()) {
    const file = join(packages, name, 'mutants.ts');
    if (!existsSync(file) && !REQUIRED.includes(name)) continue;
    const exported: Record<string, unknown> = await import(pathToFileURL(file).href);
    const lists = Object.values(exported);
    if (!lists.length || !lists.every(Array.isArray))
      throw new RunnerError(`packages/${name}/mutants.ts may only export lists`);
    for (const mutant of lists.flat()) found.add(mutant);
  }
  return [...found];
}

export async function mutants(root: string, args: string[]): Promise<number> {
  const json = args.includes('--json');
  try {
    const report = await runMutants(root, await catalogue(), args);
    if (json) console.log(JSON.stringify(report));
    else {
      if ('catalogue' in report) {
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
      for (const p of pending) console.log([p.result, p.gate, p.task].join(' '));
    }
    return 'results' in report ? exitCode(report.results) : 0;
  } catch (error) {
    const message =
      error instanceof RunnerError ? error.message : 'invalid arguments or unavailable catalogue';
    console.log(json ? JSON.stringify({ error: message }) : `error: ${message}`);
    return 1;
  }
}
