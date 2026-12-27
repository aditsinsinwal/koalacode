/** KC-001, KC-004, KC-109. Tests for the policy scanners. Bad samples are assembled so this file stays clean. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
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

// KC-109. What the verification of KC-001 and KC-004 left open.

test('a quoted --print with a value is found', () => {
  const print = `${'-'}-print`;
  for (const text of [
    `spawn('claude', ['${print}=x'])`,
    `spawn("claude", ["--model", "x", "${print}=hi there"])`,
    `spawn('claude', ['${print}='])`,
    `spawn('claude', [\`${print}=\${prompt}\`])`,
    `spawn(\n  '/usr/local/bin/claude',\n  [\n    '${print}=x',\n  ],\n)`,
  ]) {
    assert.deepEqual(
      scanModelCalls(file(text)).map((f) => f.message),
      ['runs Claude Code unattended'],
      text,
    );
  }
  assert.deepEqual(scanModelCalls(file(`spawn('claude', ['${print}er'])`)), []);
});

test('a quoted e is found as the first argument after codex', () => {
  const short = 'e';
  for (const text of [
    `spawn('codex', ['${short}', prompt])`,
    `spawn("codex", ["${short}"])`,
    `spawn('codex', ["${short}"])`,
    `spawn('codex',['${short}'])`,
    `spawn(\n  'codex',\n  [\n    '${short}',\n    prompt,\n  ],\n)`,
    `spawn('/usr/local/bin/codex', ['${short}'])`,
    `spawn('codex.cmd', ['${short}'])`,
    `const run = ['codex', '${short}', prompt];`,
  ]) {
    assert.deepEqual(
      scanModelCalls(file(text)).map((f) => f.message),
      ['runs Codex unattended'],
      text,
    );
  }
});

test('a quoted e is found after options and as the value of args', () => {
  const short = 'e';
  for (const text of [
    `spawn('codex', ['--full-auto', '${short}', prompt])`,
    `spawn('codex', ['-m', 'x', '--full-auto', '${short}'])`,
    `spawn('codex', ['-m', model, '${short}', prompt])`,
    `spawn('codex', ['-m', settings.model, '${short}'])`,
    `{ command: 'codex', args: ['${short}'] }`,
    `{ "command": "codex", "args": ["${short}"] }`,
  ]) {
    assert.equal(count(scanModelCalls(file(text))), 1, text);
  }
});

test('a quoted e is found after codex, whatever stands between them', () => {
  const short = 'e';
  for (const text of [
    `spawn('codex', [...flags, '${short}', prompt])`,
    `spawn('codex', [flag, '${short}', prompt])`,
    `spawn('codex', ['-C', join(a, b), '${short}'])`,
    `run({ command: 'codex', cwd: d, args: ['${short}'] })`,
    `spawn('codex', [\n  // The prompt follows\n  '${short}',\n  prompt,\n])`,
    `spawn('codex', [/* run */'${short}'])`,
    `spawn(['codex', ...flags, '${short}', p])`,
    `spawn(['codex', flag, '${short}', p])`,
    `const argv = ['codex', ...flags, '${short}', prompt];`,
    `subprocess.run(["codex", *flags, "${short}", prompt])`,
    `Bun.spawn(['codex', '-C', join(a, b), '${short}'])`,
    `spawn(['npx', 'codex', ...flags, '${short}'])`,
    `spawn('codex', flags.concat('${short}', p))`,
    `['claude', 'codex', '${short}']`,
    `['claude', 'codex', '-m', model, '${short}']`,
    `spawn('codex', args('${short}'))`,
    `run('codex', { cwd }, ['${short}'])`,
    `run({ command: 'codex', env: { A: '1' }, args: ['${short}'] })`,
  ]) {
    assert.equal(count(scanModelCalls(file(text))), 1, text);
  }
});

test('a quoted e further on is not a Codex run', () => {
  const short = 'e';
  for (const text of [
    `const clients = ['claude', 'codex']; const key = '${short}';`,
    `const clients = ['claude', 'codex']\nconst key = '${short}'`,
    `['claude', 'codex'].map((c) => c + '${short}')`,
    `['claude', 'codex', 'x'].map((c) => c + '${short}')`,
    `['claude', 'codex', 'x', '${short}']`,
    `const names = ["claude-code", "codex"].map((c) => c + "${short}")`,
  ]) {
    assert.deepEqual(scanModelCalls(file(text)), [], text);
  }
});

test('the long form is still found after other arguments', () => {
  const run = 'exec';
  for (const text of [
    `spawn('codex', ['--full-auto', '-m', 'x', '${run}', prompt])`,
    `{ command: 'codex', args: ['${run}'] }`,
  ]) {
    assert.equal(count(scanModelCalls(file(text))), 1, text);
  }
});

for (const [name, text] of [
  ['many programs', `'claude', 'codex', `.repeat(20_000)],
  ['many unfinished values', `'claude', '${'-'}-print=x `.repeat(20_000)],
  ['one unfinished value', `'claude', '${'-'}-print=${'x'.repeat(200_000)}`],
  ['a long gap', `'codex'${', ['.repeat(100_000)}`],
  ['many lists of arguments', `'codex', [a, `.repeat(20_000)],
  ['many long gaps', `'codex'${' '.repeat(2_000)}`.repeat(200)],
  ['many slashes', `'${'/'.repeat(200_000)}`],
] as const) {
  test(`scanning a long line for quoted runs stays fast: ${name}`, () => {
    const started = performance.now();
    scanModelCalls(file(text));
    assert.ok(performance.now() - started < 2_000);
  });
}

const sha = 'a'.repeat(40);
const replaced = (from: string, to: string) => {
  assert.ok(workflow.includes(from), from);
  return workflow.replace(from, to);
};
const PERMISSIONS = '  contents: read\n';
const JOB = workflow.slice(workflow.indexOf('  one:\n'));
const STEP = `- uses: actions/checkout@${sha} # v7`;
const TIMEOUT = '    timeout-minutes: 5\n';
/** The sample's jobs, indented twice as far. */
const wide = (text: string) => text.replace(/^ +/gm, (spaces) => spaces + spaces);

test('a key after the jobs is not read as a job', () => {
  assert.deepEqual(
    scanWorkflows([
      { path: '.github/workflows/x.yml', text: `${workflow.trimEnd()}\nenv:\n  A: b\n` },
    ]),
    [],
  );
});

const reported: Array<[name: string, message: RegExp, text: string]> = [
  // Top-level permissions
  ...(
    [
      ['a write after a blank line', '\n  issues: write\n'],
      ['a write after a line of spaces', '  \n  issues: write\n'],
      ['a write after a comment', '  # note\n  issues: write\n'],
      ['a write after a comment at the margin', '# note\n  issues: write\n'],
      ['a write after blank lines and comments', '\n  # note\n\n# note\n  issues: write\n'],
      ['a quoted write after a blank line', '\n  "issues": write\n'],
      ['another read after a blank line', '\n  issues: read\n'],
      ['another key after a comment', '  # note\n  id-token: none\n'],
    ] as const
  ).map(([name, more]): [string, RegExp, string] => [
    `permissions, ${name}`,
    /permissions/,
    replaced(PERMISSIONS, PERMISSIONS + more),
  ]),
  [
    'permissions in flow style with a write',
    /permissions/,
    replaced(`permissions:\n${PERMISSIONS}`, 'permissions: { contents: read, issues: write }\n'),
  ],
  [
    'permissions: write-all',
    /permissions/,
    replaced(`permissions:\n${PERMISSIONS}`, 'permissions: write-all\n'),
  ],
  // Jobs without a timeout
  [
    'no timeout, wide indentation',
    /timeout-minutes/,
    replaced(JOB, wide(JOB.replace(TIMEOUT, ''))),
  ],
  [
    'no timeout, one space',
    /timeout-minutes/,
    replaced(JOB, JOB.replace(TIMEOUT, '').replace(/^ {2}/gm, ' ')),
  ],
  [
    'no timeout, double-quoted id',
    /timeout-minutes/,
    replaced(JOB, JOB.replace(TIMEOUT, '').replace('one:', '"one":')),
  ],
  [
    'no timeout, single-quoted id',
    /timeout-minutes/,
    replaced(JOB, JOB.replace(TIMEOUT, '').replace('one:', "'one':")),
  ],
  [
    'no timeout in the second of two wide jobs',
    /timeout-minutes/,
    replaced(JOB, wide(JOB + JOB.replace('one:', 'two:').replace(TIMEOUT, ''))),
  ],
  [
    'no timeout in a quoted job after a plain one',
    /timeout-minutes/,
    replaced(JOB, JOB + JOB.replace('one:', '"two":').replace(TIMEOUT, '')),
  ],
  [
    'a timeout on a step only',
    /timeout-minutes/,
    replaced(TIMEOUT, '').replace(STEP, `${STEP}\n        timeout-minutes: 5`),
  ],
  [
    'a timeout on a step only, wide indentation',
    /timeout-minutes/,
    replaced(
      JOB,
      wide(JOB.replace(TIMEOUT, '').replace(STEP, `${STEP}\n        timeout-minutes: 5`)),
    ),
  ],
  // Actions that are not pinned
  ...[
    '- { uses: a/b@v1 }',
    '- {uses: a/b@v1}',
    '- { name: x, uses: a/b@v1 }',
    '- { uses: a/b@v1, with: { x: 1 } }',
    '- { "uses": "a/b@v1" }',
    "- { 'uses': 'a/b@v1' }",
    '- "uses": a/b@v1',
    "- 'uses': a/b@v1",
    '- "uses": "a/b@v1"',
    '- uses: "a/b@v1"',
    "- uses: 'a/b@v1'",
    '- name: x\n        "uses": a/b@v1',
    `- { uses: a/b@${sha} }\n      - { uses: a/b@v1 }`,
  ].map((step): [string, RegExp, string] => [
    `not pinned: ${step}`,
    /not pinned/,
    replaced(STEP, step),
  ]),
  [
    'not pinned: a list of steps in flow style',
    /not pinned/,
    replaced(`steps:\n      ${STEP}`, `steps: [{ uses: a/b@${sha} }, { uses: a/b@v1 }]`),
  ],
  // Secrets
  ...[
    'Secrets.X',
    'SECRETS.X',
    "SECRETS['X']",
    'toJSON(secrets)',
    'toJSON(SECRETS)',
    'tojson(Secrets)',
  ].map((use): [string, RegExp, string] => [
    `secret: ${use}`,
    /secret/,
    replaced('ubuntu-latest', `\${{ ${use} }}`),
  ]),
  // Not readable line by line
  ['unreadable: a job in flow style', /./, replaced(JOB, `  one: { runs-on: x, steps: [] }\n`)],
  [
    'unreadable: all jobs in flow style',
    /./,
    replaced(`jobs:\n${JOB}`, 'jobs: { one: { runs-on: x, steps: [] } }\n'),
  ],
  [
    'unreadable: a quoted jobs key and no timeout',
    /./,
    replaced(`jobs:\n${JOB}`, `"jobs":\n${JOB.replace(TIMEOUT, '')}`),
  ],
  ['unreadable: an action on the next line', /./, replaced(STEP, '- uses:\n          a/b@v1')],
  [
    'unreadable: a flow mapping at the top level',
    /cannot read/,
    replaced('jobs:\n', '{permissions: write-all}\njobs:\n'),
  ],
  [
    'unreadable: a key with a question mark in a job',
    /cannot read/,
    replaced('    steps:\n', '    ? permissions\n    : write-all\n    steps:\n'),
  ],
  ['unreadable: a space before the colon', /./, replaced(STEP, '- uses : a/b@v1')],
];

for (const [name, message, text] of reported) {
  test(`workflow reported: ${name}`, () => {
    const messages = check(text).map((f) => f.message);
    assert.ok(
      messages.some((m) => message.test(m)),
      `${JSON.stringify(messages)}\n${text}`,
    );
  });
}

for (const [name, text] of [
  [
    'blank lines and comments after the permissions',
    replaced(PERMISSIONS, `${PERMISSIONS}\n  # a\n# b\n`),
  ],
  ['wide indentation', replaced(JOB, wide(JOB))],
  ['a quoted job id', replaced('  one:', '  "one":')],
  ['two jobs', replaced(JOB, JOB + JOB.replace('one:', 'two:'))],
  ['a pinned action in flow style', replaced(STEP, `- { uses: a/b@${sha} }`)],
  ['a pinned action under a quoted key', replaced(STEP, `- "uses": a/b@${sha}`)],
  ['a pinned action in quotes', replaced(STEP, `- uses: "a/b@${sha}"`)],
  [
    'a comment about actions and secrets',
    replaced(STEP, `${STEP}\n      # { uses: a/b@v1 } SECRETS`),
  ],
] as const) {
  test(`workflow clean: ${name}`, () => assert.deepEqual(check(text), []));
}

test("the repository's own workflows are clean", () => {
  const folder = new URL('../../.github/workflows/', import.meta.url);
  const files = readdirSync(folder).map((name) => ({
    path: `.github/workflows/${name}`,
    text: readFileSync(new URL(name, folder), 'utf8'),
  }));
  assert.ok(files.length > 0);
  assert.deepEqual(scanWorkflows(files), []);
});

for (const [name, line] of [
  ['spaces', `${' '.repeat(100_000)}x`],
  ['open braces', '{ '.repeat(50_000)],
  ['uses in flow style', '{ uses: '.repeat(25_000)],
  ['quotes', `"uses"'`.repeat(25_000)],
  ['quoted keys', `"uses" `.repeat(25_000)],
  ['hashes', ' #'.repeat(50_000)],
  ['blank lines', '\n'.repeat(100_000)],
] as const) {
  test(`scanning a long workflow stays fast: ${name}`, () => {
    for (const text of [
      replaced(PERMISSIONS, `${PERMISSIONS}${line}\n`),
      replaced(STEP, `${STEP}\n      ${line}`),
    ]) {
      const started = performance.now();
      check(text);
      assert.ok(performance.now() - started < 2_000);
    }
  });
}
