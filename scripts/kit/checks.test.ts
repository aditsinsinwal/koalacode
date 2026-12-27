/**
 * KC-001, KC-004, KC-115. The policy checks read a real repository, links included, and the check runner
 * reports what really happened. I/O in a temporary directory, no network.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CHECKS, repositoryFiles } from './checks.ts';

test('links are read as their target path and never followed', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'kc-checks-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'repo');
  mkdirSync(join(base, 'outside'));
  mkdirSync(root);
  writeFileSync(join(base, 'outside.txt'), 'outside the repository');
  writeFileSync(join(root, 'file.txt'), 'inside');
  symlinkSync('../outside', join(root, 'folder-link'));
  symlinkSync('../outside.txt', join(root, 'file-link'));
  symlinkSync('../missing', join(root, 'broken-link'));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  execFileSync('git', ['init', '-q', root], { env });

  const files = repositoryFiles(root)?.sort((a, b) => a.path.localeCompare(b.path));
  assert.deepEqual(files, [
    { path: 'broken-link', text: '../missing' },
    { path: 'file-link', text: '../outside.txt' },
    { path: 'file.txt', text: 'inside' },
    { path: 'folder-link', text: '../outside' },
  ]);
});

const source = join(import.meta.dirname, '..', '..');
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^(GIT_|NODE_TEST_CONTEXT|npm_)/.test(key)),
);

/** A small committed repository that holds the real `scripts/` and the given npm scripts. */
function sampleRepo(
  t: { after: (fn: () => void) => void },
  scripts: Record<string, string>,
  packageScripts: Record<string, string> = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'kc-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env: cleanEnv });
  cpSync(join(source, 'scripts'), join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'packages/one'), { recursive: true });
  const write = (path: string, value: unknown) =>
    writeFileSync(join(root, path), JSON.stringify(value));
  write('package.json', { type: 'module', private: true, workspaces: ['packages/*'], scripts });
  write('packages/one/package.json', { name: 'one', version: '1.0.0', scripts: packageScripts });
  git('init', '-q', '-b', 'room/KC-001-x');
  git('config', 'user.name', 'Sam Example');
  git('config', 'user.email', 'sam@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('add', '.');
  git('commit', '-qm', 'first');
  return {
    root,
    kc: (...args: string[]) => {
      const run = spawnSync(join(root, 'scripts/kc'), args, {
        cwd: root,
        env: cleanEnv,
        encoding: 'utf8',
      });
      return { status: run.status, output: run.stdout + run.stderr };
    },
  };
}

const row = (id: string, status: string) => new RegExp(`\\| ${id} +\\| ${status} +\\|`);

test('a command check passes only when its command does, and the exit code follows', (t) => {
  const { kc } = sampleRepo(t, { lint: 'exit 0', typecheck: 'exit 3' });
  const good = kc('verify', '--only', 'lint');
  assert.equal(good.status, 0, good.output);
  assert.match(good.output, row('lint', 'passed'));
  const bad = kc('verify', '--only', 'typecheck');
  assert.equal(bad.status, 1, bad.output);
  assert.match(bad.output, row('typecheck', 'failed'));
  const both = kc('verify', '--only', 'typecheck', '--only', 'lint');
  assert.equal(both.status, 1, both.output);
});

test('a scan check fails on a finding', (t) => {
  const { root, kc } = sampleRepo(t, {});
  assert.equal(kc('verify', '--only', 'no-credentials').status, 0);
  writeFileSync(join(root, 'new.txt'), `sk-${'ant-'}api03-abc`);
  const result = kc('verify', '--only', 'no-credentials');
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, row('no-credentials', 'failed'));
  assert.match(result.output, /new\.txt:1:/);
});

test('a check nothing supplies is not_run, and one a package supplies really runs', (t) => {
  const none = sampleRepo(t, {}).kc('verify', '--only', 'adapter-fixture', '--only', 'scenario');
  assert.equal(none.status, 0, none.output);
  assert.match(none.output, row('adapter-fixture', 'not_run'));
  assert.match(none.output, row('scenario', 'not_run'));

  const { kc } = sampleRepo(t, {}, { 'test:fixtures': 'exit 0', 'test:scenarios': 'exit 1' });
  const fixtures = kc('verify', '--only', 'adapter-fixture');
  assert.equal(fixtures.status, 0, fixtures.output);
  assert.match(fixtures.output, row('adapter-fixture', 'passed'));
  const scenarios = kc('verify', '--only', 'scenario');
  assert.equal(scenarios.status, 1, scenarios.output);
  assert.match(scenarios.output, row('scenario', 'failed'));
});

test('an absent mutant catalogue and a bench without a server fail', (t) => {
  const result = sampleRepo(t, {}).kc('verify', '--only', 'mutants', '--only', 'latency');
  assert.match(result.output, row('mutants', 'failed'));
  assert.match(result.output, row('latency', 'failed'));
});

test('the bench decides its exit code, and the check latency follows it', (t) => {
  const { root, kc } = sampleRepo(t, {});
  const times = { name: 'sample', errors: 0, wanted: 1, targetMs: 150 };
  // Takes the place of the measuring. What is made of the rows is real.
  const stub = (body: string) =>
    writeFileSync(
      join(root, 'scripts/kit/bench.ts'),
      `import { judge } from './bench-report.ts';\nexport const bench = async () => { ${body} };\n`,
    );
  const rows = (samples: number[]) => `return [judge(${JSON.stringify({ ...times, samples })})]`;
  for (const [body, status, shown] of [
    [rows([149]), 0, /loopback/],
    [rows([150]), 1, /loopback/],
    [rows([]), 1, /unknown/],
    ["throw new Error('no server')", 1, /no server/],
  ] as const) {
    stub(body);
    const bench = kc('bench');
    assert.equal(bench.status, status, bench.output);
    assert.match(bench.output, shown);
  }
  for (const [ms, status, result] of [
    [149, 0, 'passed'],
    [150, 1, 'failed'],
  ] as const) {
    stub(rows([ms]));
    const check = kc('verify', '--only', 'latency');
    assert.equal(check.status, status, check.output);
    assert.match(check.output, row('latency', result));
  }
});

test('latency is the last check, so nothing else of verify runs beside it', () => {
  assert.equal(CHECKS.at(-1)?.id, 'latency');
});

test('no record is written from a tree with uncommitted changes', (t) => {
  const { root, kc } = sampleRepo(t, {});
  writeFileSync(join(root, 'new.txt'), 'x');
  const result = kc('record', 'KC-001', '--stdout');
  assert.equal(result.status, 1);
  assert.match(result.output, /not clean/);
});

test('CI runs every check that can run', () => {
  const workflow = readFileSync(join(source, '.github/workflows/ci.yml'), 'utf8');
  const matrix = /^ +check:\s*\[([^\]]+)\]/m.exec(workflow)?.[1] ?? '';
  assert.deepEqual(
    matrix
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
    CHECKS.map((c) => c.id),
  );
});
