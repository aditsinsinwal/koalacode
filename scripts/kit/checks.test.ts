/**
 * KC-001, KC-004, KC-115, KC-156, issue #122. The policy checks read a real repository, links included,
 * and the check runner reports what really happened, prints only what failed and keeps the rest in a
 * log. I/O in a temporary directory, no network.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CHECKS, readLog, repositoryFiles } from './checks.ts';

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
    git,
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
  // A missed target only fails where it is not just reported (D-119).
  const missed = process.platform === 'darwin' ? 0 : 1;
  for (const [body, status, shown] of [
    [rows([149]), 0, /loopback/],
    [rows([150]), missed, missed === 0 ? /A target was missed/ : /not under 150 ms/],
    [rows([]), 1, /unknown/],
    ["throw new Error('no server')", 1, /no server/],
  ] as const) {
    stub(body);
    const bench = kc('bench');
    assert.equal(bench.status, status, bench.output);
    assert.match(bench.output, shown);
  }
  for (const [samples, status, result] of [
    [[149], 0, 'passed'],
    [[150], missed, missed === 0 ? 'passed' : 'failed'],
    [[], 1, 'failed'],
  ] as const) {
    stub(rows([...samples]));
    const check = kc('verify', '--only', 'latency');
    assert.equal(check.status, status, check.output);
    assert.match(check.output, row('latency', result));
    assert.match(check.output, /loopback/, 'the figures are shown when it passes too');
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

const TAP_FAILURE = `console.log(\`TAP version 13
ok 1 - works
  ---
  duration_ms: 1
  ...
not ok 2 - breaks
  ---
  duration_ms: 1
  failureType: 'testCodeFailure'
  error: 'boom'
  ...
1..2\`);
process.exit(1);
`;

test('a passing command prints none of its output, and --verbose prints all of it', (t) => {
  const { kc } = sampleRepo(t, { lint: 'echo lint-noise' });
  const quiet = kc('verify', '--only', 'lint');
  assert.equal(quiet.status, 0, quiet.output);
  assert.match(quiet.output, row('lint', 'passed'));
  assert.doesNotMatch(quiet.output, /lint-noise/);
  assert.match(quiet.output, /^ {3}passed in \d+ s$/m);
  const verbose = kc('verify', '--only', 'lint', '--verbose');
  assert.equal(verbose.status, 0, verbose.output);
  assert.match(verbose.output, /^lint-noise$/m);
  assert.match(verbose.output, row('lint', 'passed'));
});

test('a failing command prints the start and the end of its output and names the log that holds all of it', (t) => {
  const noise =
    'for n in 1 2 3 4 5 6 7 8 9; do for m in 0 1 2 3 4 5 6 7 8 9; do echo "noise $n$m"; done; done';
  const { kc } = sampleRepo(t, { typecheck: `${noise}; echo type-error-here; exit 3` });
  const result = kc('verify', '--only', 'typecheck');
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, row('typecheck', 'failed'));
  assert.match(result.output, /^type-error-here$/m);
  assert.match(result.output, /^noise 10\n[\s\S]*^noise 29\n\(11 lines left out\)\nnoise 41$/m);
  assert.doesNotMatch(result.output, /^noise 30$/m);
  assert.doesNotMatch(result.output, /^noise 40$/m);
  const log = /^Full output: (.+)$/m.exec(result.output)?.[1] ?? '';
  assert.match(
    readFileSync(log, 'utf8'),
    /^noise 10\n[\s\S]*^noise 30\n[\s\S]*^type-error-here\n$/m,
  );
});

/** A log file in a folder of its own. */
function logFile(t: { after: (fn: () => void) => void }, text: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'kc-log-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const log = join(folder, 'check.log');
  writeFileSync(log, text);
  return log;
}

const noise = (lines: number) => 'noise line\n'.repeat(lines);

test('a log larger than the limit is read at its start and its end, in whole lines', (t) => {
  const text = `first line\nsecond line\n${'m'.repeat(1000)}\nlast but one\nlast line\n`;
  const log = logFile(t, text);
  assert.deepEqual(readLog(log, 2000), { text, leftOut: 0, unnamed: 0 });
  // The first 20 bytes end inside the second line, and the last 60 start inside the long one.
  assert.deepEqual(readLog(log, 80), {
    text: 'first line\n(2 lines left out)\nlast but one\nlast line\n',
    leftOut: 1013,
    unnamed: 0,
  });
});

test('a failing test in the middle of a log larger than the limit is kept, with what its file printed', (t) => {
  const failure =
    "# printed by the file\n# Subtest: a.test.ts\nnot ok 2 - a.test.ts\n  ---\n  exitCode: 1\n  error: 'test failed'\n  ...\n";
  const log = logFile(
    t,
    `${noise(40)}${failure}${noise(40)}ok 3 - b.test.ts\n${noise(100)}# tests 3\n`,
  );
  // Chunks of 64 bytes, so that most lines of the middle are read in two parts.
  const { text, leftOut, unnamed } = readLog(log, 800, 64);
  assert.match(
    text,
    /^(noise line\n){18}\(22 lines left out\)\n# printed by the file\n# Subtest: a\.test\.ts\nnot ok 2 - a\.test\.ts\n {2}---\n {2}exitCode: 1\n {2}error: 'test failed'\n {2}\.\.\.\n\(40 lines left out\)\nok 3 - b\.test\.ts\n\(\d+ lines left out\)\n(noise line\n)+# tests 3\n$/,
  );
  assert.ok(leftOut > 0 && leftOut < statSync(log).size, `${leftOut} bytes left out`);
  assert.equal(unnamed, 0);
});

test('a failing test that lies across the start or the end of the part left out is kept whole', (t) => {
  // The first 100 bytes end after the title of the first failing test, and the last 300 start
  // inside the error line of the second.
  const start = `${'x'.repeat(69)}\n# Subtest: a\nnot ok 1 - a\n`;
  const first = "  ---\n  error: 'first'\n  ...\n";
  const second = "# Subtest: b\nnot ok 2 - b\n  ---\n  error: 'second'\n";
  const end = `  ...\n${noise(26)}`;
  const log = logFile(t, `${start}${first}${noise(60)}${second}${end}`);
  assert.equal(start.length, 96);
  assert.equal(end.length, 292);
  assert.equal(readLog(log, 400, 64).text, `${start}${first}(60 lines left out)\n${second}${end}`);
});

test('a start or an end without a line break is kept as part of a line, and is not read as one', (t) => {
  // The first 20 bytes are part of a line that looks like a failing test, and so are the last 60.
  const start = `not ok 1 - ${'a'.repeat(40)}`;
  const failure = 'not ok 2 - b\n  ---\n  error: 2\n  ...\n';
  const end = `not ok 3 - ${'z'.repeat(190)}`;
  const log = logFile(t, `${start}\n${failure}${noise(5)}${end}`);
  assert.deepEqual(readLog(log, 80, 16), {
    text: `${start.slice(0, 20)}\n${failure}(5 lines left out)\n${'z'.repeat(60)}`,
    leftOut: start.length - 20 + 1 + failure.length + noise(5).length + end.length - 60,
    unnamed: 0,
  });
});

test('a line of the middle longer than a chunk is read whole, and a very long one is cut', (t) => {
  // A character of two bytes at every second byte, at both offsets: some chunk ends inside one.
  const wide = `  e: ${'é'.repeat(100)}\n  ee: ${'é'.repeat(100)}\n`;
  const log = logFile(
    t,
    `${noise(200)}not ok 1 - wide\n  ---\n${wide}  long: ${'x'.repeat(10_000)}\n  ...\n${noise(400)}`,
  );
  const { text } = readLog(log, 4000, 64);
  assert.match(
    text,
    new RegExp(
      `^\\(\\d+ lines left out\\)\nnot ok 1 - wide\n  ---\n${wide}  long: x{392} \\(cut from 10008 bytes\\)\n  \\.\\.\\.\n\\(\\d+ lines left out\\)$`,
      'm',
    ),
  );
});

test('a failing command with a huge log still ends with its table, and a huge line is cut', (t) => {
  const { root, kc } = sampleRepo(t, { typecheck: 'node big.mjs' });
  // 34 MB in lines of 1000 characters, then one line of 200 000, then the cause.
  writeFileSync(
    join(root, 'big.mjs'),
    "import { writeSync } from 'node:fs';\nconst block = ('x'.repeat(999) + '\\n').repeat(1000);\nfor (let n = 0; n < 34; n++) writeSync(1, block);\nwriteSync(1, 'y'.repeat(200_000) + '\\ncause-at-the-end\\n');\nprocess.exit(3);\n",
  );
  const result = kc('verify', '--only', 'typecheck');
  assert.equal(result.status, 1, result.output.slice(-2000));
  assert.ok(result.output.length < 100_000, `${result.output.length} characters were printed`);
  assert.match(result.output, /^cause-at-the-end$/m);
  assert.match(result.output, /^y{500} \(199500 more characters\)$/m);
  assert.match(
    result.output,
    /^\d+ bytes in the middle of the log were read only for the tests that failed\.$/m,
  );
  assert.match(result.output, row('typecheck', 'failed'));
});

test('a failing test is named with its error, and a passing one is not', (t) => {
  const { root, kc } = sampleRepo(t, { test: 'node fake-tests.mjs' });
  writeFileSync(join(root, 'fake-tests.mjs'), TAP_FAILURE);
  const result = kc('verify', '--only', 'unit');
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, row('unit', 'failed'));
  assert.match(
    result.output,
    /^not ok 2 - breaks\n {2}failureType: 'testCodeFailure'\n {2}error: 'boom'$/m,
  );
  assert.doesNotMatch(result.output, /ok 1 - works/);
  assert.doesNotMatch(result.output, /duration_ms/);
});

test('a failing test in the middle of a huge log is named, and tests past what is kept are counted', (t) => {
  const { root, kc } = sampleRepo(t, { test: 'node middle.mjs', lint: 'node many.mjs' });
  const start =
    "import { writeSync } from 'node:fs';\nconst block = ('x'.repeat(999) + '\\n').repeat(1000);\nconst noise = (megabytes) => { for (let n = 0; n < megabytes; n++) writeSync(1, block); };\n";
  // 10 MB of noise, one failing test, 26 MB of noise: the test is in the part that is left out.
  writeFileSync(
    join(root, 'middle.mjs'),
    `${start}writeSync(1, 'TAP version 13\\n');\nnoise(10);\nwriteSync(1, "# Subtest: lost\\nnot ok 1 - lost\\n  ---\\n  duration_ms: 1\\n  failureType: 'testCodeFailure'\\n  error: 'boom in the middle'\\n  ...\\n");\nnoise(26);\nwriteSync(1, '1..1\\n');\nprocess.exit(1);\n`,
  );
  const middle = kc('verify', '--only', 'unit');
  assert.equal(middle.status, 1, middle.output.slice(-2000));
  assert.match(
    middle.output,
    /^not ok 1 - lost\n {2}failureType: 'testCodeFailure'\n {2}error: 'boom in the middle'$/m,
  );
  assert.match(
    middle.output,
    /^\d+ bytes in the middle of the log were read only for the tests that failed\.$/m,
  );
  assert.doesNotMatch(middle.output, /are not shown/);
  assert.match(middle.output, row('unit', 'failed'));
  // 12 MB of failing tests in the part that is left out: more than is kept of it.
  writeFileSync(
    join(root, 'many.mjs'),
    `${start}const tests = ("not ok 1 - many\\n  ---\\n  error: '" + 'e'.repeat(80) + "'\\n  ...\\n").repeat(1000);\nnoise(10);\nfor (let n = 0; n < 100; n++) writeSync(1, tests);\nnoise(26);\nprocess.exit(1);\n`,
  );
  const many = kc('verify', '--only', 'lint');
  assert.equal(many.status, 1, many.output.slice(-2000));
  assert.ok(many.output.length < 100_000, `${many.output.length} characters were printed`);
  assert.match(many.output, /^not ok 1 - many$/m);
  assert.match(many.output, /^\([1-9]\d* more failing tests\)$/m);
  assert.match(many.output, /^[1-9]\d* more tests that failed there are not shown\.$/m);
  assert.match(many.output, row('lint', 'failed'));
});

test('--fast leaves out mutants and latency, says so, and is refused with --only', (t) => {
  const { kc } = sampleRepo(t, { lint: 'exit 0', typecheck: 'exit 0', test: 'exit 0' });
  const fast = kc('verify', '--fast');
  // Both fail in this repository, with no catalogue and no server, so a pass shows they did not run.
  assert.equal(fast.status, 0, fast.output);
  assert.match(fast.output, row('unit', 'passed'));
  assert.match(
    fast.output,
    /\| mutants +\| not_run +\| `scripts\/kc verify --only mutants` +\| left out by --fast/,
  );
  assert.match(fast.output, row('latency', 'not_run'));
  assert.doesNotMatch(fast.output, /^== (mutants|latency)$/m);
  assert.equal(kc('verify').status, 1);
  const both = kc('verify', '--fast', '--only', 'lint');
  assert.equal(both.status, 1, both.output);
  assert.match(both.output, /without --only/);
  assert.doesNotMatch(both.output, /\| lint/);
});

test('a record reuses a full verify of the same commit and nothing less', (t) => {
  const { root, git, kc } = sampleRepo(t, {
    lint: 'echo run >> .git/lint-runs',
    typecheck: 'exit 0',
    test: 'exit 0',
  });
  const runs = () => readFileSync(join(root, '.git/lint-runs'), 'utf8').trim().split('\n').length;
  const record = (...args: string[]) => kc('record', 'issue-12', '--stdout', ...args);

  kc('verify');
  assert.equal(runs(), 1);
  const reused = record();
  assert.equal(runs(), 1, reused.output);
  assert.match(reused.output, /Using the full verify of this commit from \d{4}-/);
  assert.match(reused.output, /^# Verification record: issue-12$/m);
  assert.match(reused.output, /^- \*\*Checks run:\*\* \d{4}-\S+, by an earlier full /m);
  assert.match(reused.output, row('lint', 'passed'));
  assert.match(reused.output, row('mutants', 'failed'));
  assert.equal(reused.status, 1, 'a failed check still fails the record');

  const fresh = record('--fresh');
  assert.equal(runs(), 2, fresh.output);
  assert.doesNotMatch(fresh.output, /Using the full verify/);
  assert.match(fresh.output, /^- \*\*Checks run:\*\* for this record$/m);

  kc('verify', '--fast');
  assert.equal(runs(), 3);
  const afterFast = record();
  assert.equal(runs(), 4, afterFast.output);
  assert.match(afterFast.output, row('mutants', 'failed'));

  git('commit', '-q', '--allow-empty', '-m', 'second');
  record();
  assert.equal(runs(), 5, 'a result for another commit is not reused');

  writeFileSync(join(root, 'new.txt'), 'x');
  kc('verify');
  rmSync(join(root, 'new.txt'));
  assert.equal(runs(), 6);
  record();
  assert.equal(runs(), 7, 'a result from a tree with uncommitted changes is not reused');
});

test('a record needs a task id of a known form', (t) => {
  const { kc } = sampleRepo(t, {});
  for (const id of ['issue-', 'KC-1', 'KC-0011', 'x-KC-001', 'issue-12b']) {
    const result = kc('record', id, '--stdout');
    assert.equal(result.status, 1, id);
    assert.match(result.output, /needs a task id such as KC-001 or issue-12/);
  }
});

test('kc test runs the files it is given and prints the totals and what failed', (t) => {
  const { root, kc } = sampleRepo(t, {});
  const header = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\n";
  mkdirSync(join(root, 'area'));
  writeFileSync(join(root, 'area/good.test.ts'), `${header}test('works', () => {});\n`);
  writeFileSync(
    join(root, 'bad.test.ts'),
    `${header}test('works', () => {});\ntest('breaks', () => assert.equal(1, 2));\n`,
  );

  const good = kc('test', 'area/good.test.ts');
  assert.equal(good.status, 0, good.output);
  assert.match(good.output, /^passed: 1 tests, 1 passed, 0 failed, 0 skipped \(node --import /m);
  assert.doesNotMatch(good.output, /ok 1 - works/);

  const folder = kc('test', 'area');
  assert.equal(folder.status, 0, folder.output);
  assert.match(folder.output, /^passed: 1 tests, .*area\/\*\*\/\*\.test\.ts\)$/m);

  const bad = kc('test', 'bad.test.ts', 'area/good.test.ts');
  assert.equal(bad.status, 1, bad.output);
  assert.match(bad.output, /^not ok \d+ - breaks$/m);
  assert.match(bad.output, /1 !== 2/);
  assert.match(bad.output, /^failed: 3 tests, 2 passed, 1 failed, 0 skipped /m);
  assert.match(bad.output, /^Full output: .+test\.log$/m);

  const missing = kc('test', 'none.test.ts');
  assert.equal(missing.status, 1);
  assert.match(missing.output, /no such test file or folder: none\.test\.ts/);
  const outside = kc('test', '..');
  assert.equal(outside.status, 1);
  assert.match(outside.output, /outside this repository/);
  const empty = kc('test', 'area/*.none.ts');
  assert.equal(empty.status, 1, empty.output);
  assert.match(empty.output, /no tests ran/);
});

test('kc test fails a test file that holds no tests', (t) => {
  const { root, kc } = sampleRepo(t, {});
  mkdirSync(join(root, 'area'));
  writeFileSync(
    join(root, 'area/good.test.ts'),
    "import { test } from 'node:test';\ntest('works', () => {});\n",
  );
  // The test is never registered, as when its file imports `test` from the wrong place.
  writeFileSync(join(root, 'area/none.test.ts'), 'export const test = () => {};\n');

  const alone = kc('test', 'area/none.test.ts');
  assert.equal(alone.status, 1, alone.output);
  assert.match(alone.output, /^no tests in: area\/none\.test\.ts$/m);
  assert.match(alone.output, /^failed: 1 tests, /m);
  assert.doesNotMatch(alone.output, /^passed/m);

  const folder = kc('test', 'area');
  assert.equal(folder.status, 1, folder.output);
  assert.match(folder.output, /^no tests in: area\/none\.test\.ts$/m);
  assert.match(folder.output, /^failed: 2 tests, /m);

  // Only the path of a test file is read as that file. A test with another name ran as a test.
  writeFileSync(
    join(root, 'named.test.ts'),
    "import { test } from 'node:test';\ntest('good.test.ts', () => {});\ntest('area', () => {});\n",
  );
  const named = kc('test', 'named.test.ts');
  assert.equal(named.status, 0, named.output);
  assert.match(named.output, /^passed: 2 tests, /m);
});

test('kc test blocks the network as the unit suite does', (t) => {
  const { root } = sampleRepo(t, {});
  writeFileSync(
    join(root, 'net.test.ts'),
    "import dns from 'node:dns';\nimport { test } from 'node:test';\ntest('looks a name up', async () => {\n  await dns.promises.lookup('example.invalid');\n});\n",
  );
  // This suite's own guard reaches child processes through NODE_OPTIONS. Without it, as when an
  // agent runs the command, the guard has to come from `kc test` itself.
  const { NODE_OPTIONS: _, ...env } = cleanEnv;
  const run = spawnSync(join(root, 'scripts/kc'), ['test', 'net.test.ts'], {
    cwd: root,
    env,
    encoding: 'utf8',
  });
  const result = { status: run.status, output: run.stdout + run.stderr };
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /^not ok 1 - looks a name up$/m);
  assert.match(result.output, /Tests may not use the network \(tried example\.invalid\)/);
});

test('kc next follows a branch from its first commit to the push', (t) => {
  const { root, git, kc } = sampleRepo(t, { lint: 'exit 0', typecheck: 'exit 0', test: 'exit 0' });
  const step = () => /^step {4}(.+)$/m.exec(kc('next').output)?.[1];
  assert.equal(step(), 'fetch');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.equal(step(), 'build');
  writeFileSync(join(root, 'new.txt'), 'x');
  assert.equal(step(), 'commit');
  git('add', '.');
  git('commit', '-qm', 'second');
  assert.equal(step(), 'verify');
  assert.equal(kc('verify', '--only', 'lint').status, 0);
  assert.equal(step(), 'verify', 'one check is not a verify of the commit');
  assert.equal(kc('verify', '--fast').status, 0);
  const pushing = kc('next').output;
  assert.match(pushing, /^task {4}KC-001$/m);
  assert.match(pushing, /^main {4}1 commit ahead of origin\/main, 0 behind/m);
  assert.match(pushing, /^verify {2}the fast checks passed for this commit$/m);
  assert.match(pushing, /^pushed {2}no upstream branch$/m);
  assert.match(pushing, /^step {4}push$/m);
  git('remote', 'add', 'origin', root);
  git('update-ref', 'refs/remotes/origin/room/KC-001-x', 'HEAD');
  git('config', 'branch.room/KC-001-x.remote', 'origin');
  git('config', 'branch.room/KC-001-x.merge', 'refs/heads/room/KC-001-x');
  assert.equal(step(), 'wait');
  writeFileSync(join(root, 'lint-breaks'), 'x');
  git('add', '.');
  git('commit', '-qm', 'third');
  assert.equal(step(), 'verify');
  assert.ok(existsSync(join(root, '.git/kc-logs/lint.log')));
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
