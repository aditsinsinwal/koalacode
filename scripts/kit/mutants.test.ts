/**
 * KC-123. I/O in disposable synthetic repositories only. No network.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { exitCode, type Mutant, runMutants } from './mutants.ts';

const original = 'export const value = 1; // same same\n';
function mutant(id: string, replacement: string, search = '1'): Mutant {
  return {
    id,
    gate: 'sample gate',
    file: 'value.ts',
    search,
    replacement,
    description: 'Change a number.',
    test: 'value.test.ts',
  };
}
const killed = mutant('broken', '0');
const survivor = { ...mutant('still-good', '2'), gate: 'positive' };
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^(GIT_|NODE_TEST_CONTEXT|npm_)/.test(key)),
);

function fixture(t: TestContext, catalogue: Mutant[] = [killed, survivor]) {
  const base = mkdtempSync(join(tmpdir(), 'kc-proof-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'repo');
  const temp = join(base, 'tmp');
  mkdirSync(temp);
  mkdirSync(join(root, 'packages/core'), { recursive: true });
  cpSync(join(import.meta.dirname, '..'), join(root, 'scripts'), { recursive: true });
  const write = (name: string, data: string) => writeFileSync(join(root, name), data);
  write(
    'package.json',
    JSON.stringify({ type: 'module', scripts: { test: 'node --test value.test.ts' } }),
  );
  write('packages/core/mutants.ts', `export const coreMutants = ${JSON.stringify(catalogue)};`);
  write('value.ts', original);
  write(
    'value.test.ts',
    `
 import {test} from 'node:test';
 import assert from 'node:assert/strict';
 import {value} from './value.ts';
 test('positive',()=>assert.ok(value>0));
 `,
  );
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, env, encoding: 'utf8' });
  git('init', '-q');
  git('add', '.');
  const kc = (...args: string[]) =>
    spawnSync(process.execPath, ['scripts/kit/main.ts', 'mutants', '--json', ...args], {
      cwd: root,
      env: { ...env, TMPDIR: temp },
      encoding: 'utf8',
      timeout: 30000,
    });
  return { root, temp, kc, write, git };
}

test('only a failing test kills a mutant, and each change starts clean', async (t) => {
  const { root } = fixture(t);
  const report = await runMutants(
    root,
    [
      killed,
      survivor,
      mutant('missing', '', 'absent'),
      mutant('duplicate', '', 'same'),
      mutant('syntax', ')'),
    ],
    [],
  );
  assert.ok('results' in report);
  assert.deepEqual(
    report.results.map((r) => r.reason ?? r.result),
    [
      'killed',
      'survived',
      'search missing',
      'search not unique',
      'test runner failed or ran no tests',
    ],
  );
  assert.deepEqual(report.totals, { killed: 1, survived: 1, error: 3, timeout: 0 });
  assert.equal(readFileSync(join(root, 'value.ts'), 'utf8'), original);
});

for (const change of [mutant('missing', '', 'absent'), mutant('syntax', ')')]) {
  test(`CLI exits 1 for a single ${change.id} error`, (t) => {
    const { kc } = fixture(t, [change]);
    const run = kc();
    assert.deepEqual(JSON.parse(run.stdout).totals, {
      killed: 0,
      survived: 0,
      timeout: 0,
      error: 1,
    });
    assert.equal(run.status, 1);
  });
}

test('only killed mutants allow a successful exit', () => {
  for (const result of ['killed', 'survived', 'error', 'timeout'] as const) {
    assert.equal(exitCode([{ result: 'killed' }, { result }]), result === 'killed' ? 0 : 1, result);
  }
});

test('a hung mutant times out and fails the command', async (t) => {
  const { root } = fixture(t);
  const report = await runMutants(root, [mutant('hang', '1; while(true) {}')], [], 500);
  assert.ok('results' in report);
  assert.equal(report.results[0]?.result, 'timeout');
  assert.equal(exitCode(report.results), 1);
});

test('list is stable, filters combine ids and gates, and an unmatched pattern fails', (t) => {
  const { kc } = fixture(t);
  const list = kc('--list', '--only', 'positive', '--only', 'bro');
  assert.equal(list.status, 0);
  assert.equal(list.stdout, kc('--list').stdout);
  const report = JSON.parse(list.stdout);
  assert.deepEqual(report.catalogue, [killed, survivor]);
  assert.ok(report.pending.some((p: { result: string }) => p.result === 'pending'));
  const none = kc('--only', 'absent');
  assert.equal(none.status, 1);
  assert.match(none.stdout, /no matching mutants/);
  assert.equal(kc('--only', 'broken').status, 0);
  assert.equal(kc('--only', 'positive').status, 1);
});

test('a failed baseline stops before mutation', (t) => {
  const { kc, write } = fixture(t);
  write('value.ts', 'export const value = -1;');
  const run = kc();
  assert.equal(run.status, 1);
  assert.deepEqual(JSON.parse(run.stdout), { error: 'baseline failed: npm test --silent' });
});

test('reject repeated ids even in list mode', async (t) => {
  const { root } = fixture(t);
  await assert.rejects(runMutants(root, [killed, killed], ['--list']), /duplicate mutant id/);
});

test('a copy skips links, preloads the network guard and keeps stdout separate', async (t) => {
  const { root, write } = fixture(t);
  symlinkSync('value.ts', join(root, 'alias.ts'));
  write(
    'value.test.ts',
    `
    import {test} from 'node:test';
    import {existsSync} from 'node:fs';
    import {value} from './value.ts';
    console.log('test output');
    test('copy',()=>{
      if(value === 1) return;
      if(existsSync('alias.ts')) throw Error('copied link');
      if(!process.execArgv.includes('./scripts/test-setup/no-network.mjs')) throw Error('no guard');
    });
  `,
  );
  const report = await runMutants(root, [survivor], []);
  assert.ok('results' in report);
  assert.equal(report.results[0]?.result, 'survived');
});

test('empty, skipped and crashing tests give no evidence', async (t) => {
  const { root, write } = fixture(t);
  write(
    'value.test.ts',
    `
    import {test} from 'node:test';
    import {value} from './value.ts';
    if(value===1) test('baseline',()=>{});
    if(value===2) test.skip('skipped',()=>{});
    if(value===3) test('crash',()=>{throw new TypeError('broken replacement')});
  `,
  );
  const report = await runMutants(root, [killed, survivor, mutant('crash', '3')], []);
  assert.ok('results' in report);
  assert.deepEqual(
    report.results.map((m) => m.result),
    ['error', 'error', 'error'],
  );
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  test(`${signal} during a mutant leaves the tree intact and removes the copy`, (t) => {
    const interrupt = mutant(
      'interrupt',
      `1; process.kill(process.ppid, '${signal}'); setTimeout(()=>{},3000)`,
    );
    const { kc, root, temp, git } = fixture(t, [interrupt]);
    const run = kc();
    assert.equal(run.status, 1);
    assert.deepEqual(JSON.parse(run.stdout), { error: 'interrupted' });
    assert.equal(readFileSync(join(root, 'value.ts'), 'utf8'), original);
    assert.equal(git('diff', '--name-only'), '');
    assert.deepEqual(
      readdirSync(temp).filter((name) => name.startsWith('kc-mutant-')),
      [],
    );
  });
}
