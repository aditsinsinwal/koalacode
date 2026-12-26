/** KC-001, KC-004. Tests for the policy scanners. Bad samples are assembled so this file stays clean. */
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
    `github${'_pat_'}${'a1'.repeat(15)}`,
    `npm${'_'}${'a1'.repeat(18)}`,
    `AK${'IA'}${'A1'.repeat(8)}`,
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
    `process.env.ANTHROPIC_${'AUTH_TOKEN'}`,
    `process.env.CLAUDE_CODE_${'OAUTH_TOKEN'}`,
    `process.env.OPENAI_${'API_KEY'}`,
    `process.env.CODEX_${'API_KEY'}`,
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
    `import(\n  'open${'ai'}'\n)`,
  ];
  for (const text of bad) {
    assert.equal(count(scanModelCalls(file(text))) > 0, true, text);
    assert.equal(count(scanModelCalls(file(text, 'docs/a.md'))), 0, text);
  }
});

test('every model host is found', () => {
  const hosts = [
    ['api', 'anthropic', 'com'],
    ['console', 'anthropic', 'com'],
    ['platform', 'claude', 'com'],
    ['claude', 'ai'],
    ['api', 'openai', 'com'],
    ['auth', 'openai', 'com'],
    ['chatgpt', 'com'],
    ['generativelanguage', 'googleapis', 'com'],
    ['openrouter', 'ai'],
  ];
  for (const parts of hosts) {
    const text = `fetch('https://${parts.join('.')}/v1')`;
    assert.equal(count(scanModelCalls(file(text))), 1, text);
  }
});

test('every model SDK is found, imported or listed as a dependency', () => {
  const packages = [
    ['@anthropic', '-ai/sdk'],
    ['@open', 'ai/agents'],
    ['open', 'ai'],
    ['@ai', '-sdk/x'],
    ['a', 'i'],
    ['@google/', 'genai'],
    ['@google/', 'generative-ai'],
    ['@google-cloud/', 'vertexai'],
    ['@mistralai', '/mistralai'],
    ['@lang', 'chain/core'],
    ['lang', 'chain'],
    ['olla', 'ma'],
    ['@azure/', 'openai'],
    ['@aws-sdk/', 'client-bedrock-runtime'],
    ['cohere', '-ai'],
  ];
  for (const parts of packages) {
    const name = parts.join('');
    for (const text of [`import x from '${name}';`, `require("${name}")`, `"${name}": "1.0.0"`]) {
      assert.equal(count(scanModelCalls(file(text))), 1, text);
    }
  }
});

test('unattended client runs are found however the process is started', () => {
  const [dash, run, short] = ['-', 'exec', 'e'];
  const p = `'${dash}p'`;
  const bad = [
    `spawn('claude', [${p}, prompt])`,
    `spawn("claude", ["--model", "x", "${dash}p", prompt])`,
    `execFileSync('claude', ['${dash}-print', prompt])`,
    `spawn(\n  'claude',\n  [\n    ${p},\n  ],\n)`,
    `spawn('/usr/local/bin/claude', [${p}])`,
    `spawn('claude.cmd', [${p}])`,
    `{ command: 'claude', args: ['--verbose', ${p}] }`,
    `const run = ['claude', ${p}];`,
    `exec('claude ${dash}p hi')`,
    `claude ${dash}cp hi`,
    `claude --model x ${dash}-print hi`,
    `claude \\\n  ${dash}p hi`,
    `claude --model x \\\n  --verbose \\\n  ${dash}p hi`,
    `spawn('codex', ['${run}', prompt])`,
    `spawn('codex', ['--full-auto', '${run}'])`,
    `spawnSync("codex", ["${short}", prompt])`,
    `codex --full-auto ${run} hi`,
    `codex -m x --config a=b ${run} hi`,
    `codex --model=x ${short} hi`,
    `codex \\\n  ${run} hi`,
  ];
  for (const text of bad) {
    assert.equal(count(scanModelCalls(file(text))), 1, text);
    assert.equal(count(scanModelCalls(file(text, 'docs/a.md'))), 0, text);
  }
});

test('a finding names the line its match starts on, once', () => {
  const dash = '-';
  const run = `spawn(\n  'claude',\n  ['${dash}p'],\n);`;
  assert.deepEqual(scanModelCalls(file(`// one\n\n${run}\n// end\n${run}`)), [
    { path: 'packages/x/src/a.ts', line: 4, message: 'runs Claude Code unattended' },
    { path: 'packages/x/src/a.ts', line: 9, message: 'runs Claude Code unattended' },
  ]);
});

test('two matches on one line give one finding', () => {
  const run = `spawn('claude', ['${'-'}p']);`;
  assert.equal(scanModelCalls(file(`${run} ${run}`)).length, 1);
});

test('scanning a long line stays fast', () => {
  const text = `${'claude x '.repeat(20_000)}\n${'codex -m x '.repeat(20_000)}`;
  const started = performance.now();
  scanModelCalls(file(text));
  assert.ok(performance.now() - started < 2_000);
});

test('ordinary code is clean', () => {
  const good = [
    `import { x } from './ai.ts';`,
    `import { y } from '@koalacode/core';`,
    `// see https://code.claude.com/docs/en/hooks`,
    `const client = 'claude-code';`,
    `koala join kc_example`,
    `mkdir -p codex`,
    `spawn('claude', ['plugin', 'install', 'koala']);\nspawn('mkdir', ['${'-p'}', dir]);`,
    `spawn('claude', ['mcp', 'add', 'koala'])`,
    `const clients = ['claude', 'codex'];\nconst verb = '${'exec'}';`,
    `// Codex e.g. codex e.g.`,
    `codex mcp add koala\nexec node`,
    `claude mcp add koala\nmkdir ${'-p'} dist`,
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
