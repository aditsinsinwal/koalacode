/** KC-001. Tests for the policy scanners. Bad samples are assembled so this file stays clean. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Finding, scanCredentials, scanModelCalls, scanWorkflows } from './policy.ts';

const file = (text: string, path = 'packages/x/src/a.ts') => [{ path, text }];
const count = (findings: Finding[]) => findings.length;

test('credentials are found in any file, prose included', () => {
  const bad = [
    `sk-${'ant-'}api03-abc`,
    `sk-${'proj-'}${'a1'.repeat(15)}`,
    `gh${'p_'}${'a'.repeat(36)}`,
    `kc${'_'}${'a1'.repeat(20)}`,
    `-----BEGIN RSA ${'PRIVATE'} KEY-----`,
    `ey${'J'}${'a'.repeat(20)}.ey${'J'}${'b'.repeat(20)}.sig`,
  ];
  for (const text of bad) {
    assert.equal(count(scanCredentials(file(text))) > 0, true, text);
    assert.equal(count(scanCredentials(file(text, 'docs/a.md'))) > 0, true, text);
  }
});

test('code may not name credential stores, prose may', () => {
  const bad = [
    `'.claude/.credentials${'.json'}'`,
    `join(home, '.codex', 'auth${'.json'}')`,
    `"Claude Code${'-credentials'}"`,
    `process.env.ANTHROPIC_${'API_KEY'}`,
  ];
  for (const text of bad) {
    assert.equal(count(scanCredentials(file(text))), 1, text);
    assert.equal(count(scanCredentials(file(text, 'docs/a.md'))), 0, text);
  }
});

test('model SDKs, hosts and unattended runs are found in code', () => {
  const bad = [
    `import A from '@anthropic${'-ai'}/sdk';`,
    `const x = await import("open${'ai'}");`,
    `import { generateText } from 'a${'i'}';`,
    `"@ai${'-sdk'}/openai": "1.0.0"`,
    `"node_modules/open${'ai'}": {`,
    `fetch('https://api.${'anthropic'}.com/v1')`,
    `fetch('https://api.${'openai'}.com/v1')`,
    `run: claude ${'-p'} "hi"`,
    `codex ${'exec'} "hi"`,
  ];
  for (const text of bad) {
    assert.equal(count(scanModelCalls(file(text))) > 0, true, text);
    assert.equal(count(scanModelCalls(file(text, 'docs/a.md'))), 0, text);
  }
});

test('ordinary code is clean', () => {
  const good = [
    `import { x } from './ai.ts';`,
    `import { y } from '@koalacode/core';`,
    `// see https://code.claude.com/docs/en/hooks`,
    `const client = 'claude-code';`,
    `koala join kc_example`,
    `mkdir -p codex`,
  ];
  for (const text of good) {
    assert.deepEqual([...scanModelCalls(file(text)), ...scanCredentials(file(text))], [], text);
  }
});

const workflow = `# KC-001. Example.
# Network: GitHub only.
name: ci
permissions:
  contents: read

concurrency:
  group: x
  cancel-in-progress: true

jobs:
  one:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@${'a'.repeat(40)} # v7
`;
const check = (text: string) => scanWorkflows(file(text, '.github/workflows/ci.yml'));

test('a workflow that follows the rules is clean', () => assert.deepEqual(check(workflow), []));

for (const [name, from, to] of [
  ['unpinned action', 'a'.repeat(40), 'v7'],
  ['missing timeout', '    timeout-minutes: 5\n', ''],
  ['write permission', '  contents: read\n', '  contents: write\n'],
  ['extra permission', '  contents: read\n', '  contents: read\n  issues: write\n'],
  ['job permission', '    timeout-minutes: 5\n', '    timeout-minutes: 5\n    permissions: {}\n'],
  ['no concurrency cancel', 'cancel-in-progress: true', 'cancel-in-progress: false'],
  ['secret', 'runs-on: ubuntu-latest', `runs-on: \${{ secrets.X }}`],
  ['no task in header', 'KC-001', 'CI'],
  ['no network note in header', '# Network: GitHub only.\n', ''],
] as const) {
  test(`workflow rule: ${name}`, () => {
    assert.ok(workflow.includes(from));
    assert.equal(count(check(workflow.replace(from, to))), 1);
  });
}
