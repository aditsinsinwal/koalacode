/**
 * KC-123. KC-129. KC-135. I/O in disposable synthetic repositories only. No network.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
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
import type { TestEvent } from 'node:test/reporters';
import verdict from './mutant-reporter.ts';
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
  for (const name of ['core', 'server', 'adapter-claude-code'])
    mkdirSync(join(root, 'packages', name), { recursive: true });
  cpSync(join(import.meta.dirname, '..'), join(root, 'scripts'), { recursive: true });
  const write = (name: string, data: string) => writeFileSync(join(root, name), data);
  write(
    'package.json',
    JSON.stringify({ type: 'module', scripts: { test: 'node --test value.test.ts' } }),
  );
  write('packages/core/mutants.ts', `export const coreMutants = ${JSON.stringify(catalogue)};`);
  write('packages/server/mutants.ts', 'export const serverMutants = [];');
  write('packages/adapter-claude-code/mutants.ts', 'export const claudeCodeMutants = [];');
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

test('every package with a catalogue counts, and one that is passed on counts once', (t) => {
  const { kc, root, write } = fixture(t);
  for (const name of ['alone', 'extra', 'no-catalogue']) mkdirSync(join(root, 'packages', name));
  // No other package passes this one on.
  write('packages/alone/mutants.ts', `export const own = [${JSON.stringify(mutant('own', '0'))}];`);
  write(
    'packages/extra/mutants.ts',
    `export const extra = [${JSON.stringify(mutant('new', '0'))}];`,
  );
  write(
    'packages/adapter-claude-code/mutants.ts',
    "import { extra } from '../extra/mutants.ts';\nexport const claudeCodeMutants = [...extra];",
  );
  const { catalogue } = JSON.parse(kc('--list').stdout);
  assert.deepEqual(
    catalogue.map(({ id }: Mutant) => id),
    ['new', 'own', 'broken', 'still-good'],
  );
});

test('a catalogue that is missing or no list fails', (t) => {
  const { kc, root, write } = fixture(t);
  rmSync(join(root, 'packages', 'server', 'mutants.ts'));
  assert.equal(kc('--list').status, 1);
  write('packages/server/mutants.ts', 'export const serverMutants = [];');
  assert.equal(kc('--list').status, 0);
  mkdirSync(join(root, 'packages', 'extra'));
  for (const text of ['', 'export const extra = 1;']) {
    write('packages/extra/mutants.ts', text);
    const { status, stdout } = kc('--list');
    assert.equal(status, 1);
    assert.match(stdout, /extra\/mutants\.ts may only export lists/);
  }
});

test('a failed baseline stops before mutation and names the tests that failed', (t) => {
  const { kc, write, temp } = fixture(t);
  write(
    'value.test.ts',
    `import {test} from 'node:test';
    test('is fine',()=>{});
    test('is planned',{todo:true},()=>{throw new Error('later')});
    test('is broken',()=>{console.log('wombat');throw new Error('wombat')});
    test('group',async(t)=>{await t.test('inner',()=>{throw new Error('wombat')})});`,
  );
  const run = kc();
  assert.equal(run.status, 1);
  assert.deepEqual(JSON.parse(run.stdout), {
    error: `baseline failed: npm test --silent
  not ok is broken
  not ok inner
  not ok group`,
  });
  assert.deepEqual(
    readdirSync(temp).filter((name) => name.startsWith('kc-')),
    [],
  );
});

test('a failed baseline names at most 20 tests, and none when it has no names', (t) => {
  const { kc, write } = fixture(t);
  const error = () => JSON.parse(kc().stdout).error.split('\n');
  write(
    'value.test.ts',
    `import {test} from 'node:test';
    for(let i=1;i<=22;i++) test('t'+i,()=>{throw new Error('x')});`,
  );
  const lines = error();
  assert.equal(lines.length, 22);
  assert.deepEqual(
    [lines[1], lines[20], lines[21]],
    ['  not ok t1', '  not ok t20', '  and 2 more'],
  );
  write('package.json', JSON.stringify({ type: 'module', scripts: { test: 'exit 3' } }));
  assert.deepEqual(error(), ['baseline failed: npm test --silent']);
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

test('a package in the copy imports the changed copy of another one', async (t) => {
  const { root, write } = fixture(t);
  write(
    'packages/core/package.json',
    '{"name":"@demo/core","type":"module","exports":"./value.ts"}',
  );
  write('packages/core/value.ts', original);
  write(
    'packages/server/value.test.ts',
    `
    import {test} from 'node:test';
    import assert from 'node:assert/strict';
    import {value} from '@demo/core';
    test('positive',()=>assert.ok(value>0));
  `,
  );
  const across = { file: 'packages/core/value.ts', test: 'packages/server/value.test.ts' };
  const report = await runMutants(
    root,
    [
      { ...killed, ...across },
      { ...survivor, ...across },
    ],
    [],
  );
  assert.ok('results' in report);
  assert.deepEqual(
    report.results.map((m) => m.result),
    ['killed', 'survived'],
  );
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

test('a runtime error takes precedence over an assertion failure in either order', async (t) => {
  const { root, write } = fixture(t);
  write(
    'value.test.ts',
    `
    import {test} from 'node:test';
    import assert from 'node:assert/strict';
    import {value} from './value.ts';
    const crash = () => { throw new TypeError('bad replacement') };
    if (value === 0) test('before', crash);
    test('unchanged', () => assert.equal(value, 1));
    if (value === 2) test('after', crash);
  `,
  );
  const report = await runMutants(root, [killed, survivor], []);
  assert.ok('results' in report);
  assert.deepEqual(
    report.results.map((m) => m.result),
    ['error', 'error'],
  );
});

async function reported(...events: TestEvent[]) {
  async function* source() {
    yield* events;
  }
  return (await verdict(source()).next()).value;
}

const event = { file: 'sample.test.ts', name: 'sample', nesting: 0, testNumber: 1 };
function failure(failureType: string, todo = false): Extract<TestEvent, { type: 'test:fail' }> {
  const error = Object.assign(new Error(), {
    failureType,
    cause: new assert.AssertionError({ message: 'synthetic failure' }),
  });
  return { type: 'test:fail', data: { ...event, todo, details: { duration_ms: 0, error } } };
}

test('the reporter ignores suite passes and both outcomes of TODO tests', async () => {
  assert.equal(
    await reported({
      type: 'test:pass',
      data: { ...event, details: { duration_ms: 0, type: 'suite' } },
    }),
    'empty',
  );
  assert.equal(
    await reported({
      type: 'test:pass',
      data: { ...event, todo: true, details: { duration_ms: 0 } },
    }),
    'empty',
  );
  assert.equal(await reported(failure('testCodeFailure', true)), 'empty');
});

test('only test code assertions count, and a parent failure preserves the subtest verdict', async () => {
  assert.equal(await reported(failure('hookFailed')), 'error');
  assert.equal(await reported(failure('testCodeFailure'), failure('subtestsFailed')), 'failed');
});

const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
test('the runner restores signal listeners on success and baseline failure', async (t) => {
  const { root, write } = fixture(t);
  const listeners = () => signals.map((signal) => process.listeners(signal));
  const before = listeners();
  await runMutants(root, [killed], []);
  assert.deepEqual(listeners(), before);
  write('value.ts', 'export const value = -1;');
  await assert.rejects(runMutants(root, [killed], []), /baseline failed/);
  assert.deepEqual(listeners(), before);
});

for (const signal of signals) {
  test(`${signal} kills the test child, removes the copy and leaves the tree intact`, (t) => {
    const interrupt = mutant(
      'interrupt',
      // Record a natural exit outside the copy so cleanup cannot hide a missed kill.
      `1;
      import {writeFileSync} from 'node:fs';
      import {join} from 'node:path';
      import {tmpdir} from 'node:os';
      writeFileSync(join(tmpdir(),'child.pid'),String(process.pid));
      process.on('exit',()=>writeFileSync(join(tmpdir(),'natural-exit'),''));
      setTimeout(()=>{},3000);
      process.kill(process.ppid, '${signal}')`,
    );
    const { kc, root, temp, git } = fixture(t, [interrupt]);
    const run = kc();
    assert.equal(run.status, 1);
    assert.deepEqual(JSON.parse(run.stdout), { error: 'interrupted' });
    const pid = Number(readFileSync(join(temp, 'child.pid'), 'utf8'));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal(existsSync(join(temp, 'natural-exit')), false);
    assert.equal(readFileSync(join(root, 'value.ts'), 'utf8'), original);
    assert.equal(git('diff', '--name-only'), '');
    assert.deepEqual(
      readdirSync(temp).filter((name) => name.startsWith('kc-mutant-')),
      [],
    );
  });
}
