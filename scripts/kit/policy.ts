/**
 * KC-001, KC-004. Repository policy scanners: no credentials, no model calls, workflow rules.
 *
 * Purity: pure. Each scanner takes file contents and returns findings.
 * Reads: only its arguments.
 *
 * Patterns are assembled from parts so this file does not match itself. That way no file in the
 * repository needs an exemption.
 */
export interface SourceFile {
  path: string;
  text: string;
}

export interface Finding {
  path: string;
  line: number;
  message: string;
}

interface Rule {
  pattern: RegExp;
  message: string;
}

const join = (...parts: string[]) => parts.join('');
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** Prose may name hosts, auth files and commands. Everything else may not. */
const isProse = (path: string) => /\.(md|txt)$/.test(path) || path === 'LICENSE';

/** Patterns see the whole file, so a match may span lines. One finding per message and line. */
function scan(files: readonly SourceFile[], rules: readonly Rule[]): Finding[] {
  const findings: Finding[] = [];
  for (const { path, text } of files) {
    const seen = new Set<string>();
    const found: Finding[] = [];
    for (const { pattern, message } of rules) {
      let line = 1;
      let counted = 0;
      for (const { index } of text.matchAll(new RegExp(pattern, `${pattern.flags}g`))) {
        for (; counted < index; counted++) if (text[counted] === '\n') line++;
        const key = `${line} ${message}`;
        if (!seen.has(key)) found.push({ path, line, message });
        seen.add(key);
      }
    }
    findings.push(...found.sort((a, b) => a.line - b.line));
  }
  return findings;
}

const SECRET_RULES: Rule[] = [
  { pattern: new RegExp(join('sk-', 'ant-[A-Za-z0-9]')), message: 'looks like an Anthropic key' },
  {
    pattern: new RegExp(join('\\bsk-', '(proj-)?[A-Za-z0-9_-]{20,}')),
    message: 'looks like an API key',
  },
  {
    pattern: new RegExp(join('\\bgh[pousr]', '_[A-Za-z0-9]{30,}')),
    message: 'looks like a GitHub token',
  },
  {
    pattern: new RegExp(join('github', '_pat_[A-Za-z0-9_]{20,}')),
    message: 'looks like a GitHub token',
  },
  { pattern: new RegExp(join('\\bnpm', '_[A-Za-z0-9]{30,}')), message: 'looks like an npm token' },
  { pattern: new RegExp(join('\\bAK', 'IA[0-9A-Z]{16}\\b')), message: 'looks like an AWS key' },
  {
    pattern: new RegExp(join('\\beyJ', '[\\w-]{10,}\\.eyJ', '[\\w-]{10,}\\.')),
    message: 'looks like a JWT',
  },
  { pattern: new RegExp(join('-----BEGIN [A-Z ]*', 'PRIVATE KEY')), message: 'private key' },
  {
    pattern: new RegExp(join('\\bkc', '_[A-Za-z0-9_-]{32,}')),
    message: 'looks like a koalacode room token',
  },
];

const AUTH_STORE_RULES: Rule[] = [
  {
    pattern: new RegExp(join('\\.credentials', '\\.json')),
    message: 'names a Claude credentials file',
  },
  {
    pattern: new RegExp(join('Claude Code', '-credentials')),
    message: 'names the Claude keychain entry',
  },
  {
    pattern: new RegExp(join('codex', '[\\\\/\'", ]+auth', '\\.json'), 'i'),
    message: 'names the Codex auth file',
  },
  {
    pattern: new RegExp(join('CLAUDE_CODE_', 'OAUTH_TOKEN|ANTHROPIC_', '(API_KEY|AUTH_TOKEN)')),
    message: 'names an Anthropic credential variable',
  },
  {
    pattern: new RegExp(join('OPENAI_', 'API_KEY|CODEX_', 'API_KEY')),
    message: 'names an OpenAI credential variable',
  },
];

/** BRIEF §2 rule 2: no credentials in the repo, and no code that names where they are kept. */
export function scanCredentials(files: readonly SourceFile[]): Finding[] {
  return [
    ...scan(files, SECRET_RULES),
    ...scan(
      files.filter((f) => !isProse(f.path)),
      AUTH_STORE_RULES,
    ),
  ];
}

const MODEL_HOSTS = [
  ['api', 'anthropic', 'com'],
  ['console', 'anthropic', 'com'],
  ['platform', 'claude', 'com'],
  ['claude', 'ai'],
  ['api', 'openai', 'com'],
  ['auth', 'openai', 'com'],
  ['chatgpt', 'com'],
  ['generativelanguage', 'googleapis', 'com'],
  ['openrouter', 'ai'],
].map((parts) => parts.join('.'));

const MODEL_PACKAGES = [
  join('@anthropic', '-ai/'),
  join('@open', 'ai/'),
  join('open', 'ai'),
  join('@ai', '-sdk/'),
  join('a', 'i'),
  join('@google/', 'genai'),
  join('@google/', 'generative-ai'),
  join('@mistralai', '/'),
  join('@lang', 'chain/'),
  join('lang', 'chain'),
  join('olla', 'ma'),
  join('@azure/', 'openai'),
  join('@aws-sdk/', 'client-bedrock-runtime'),
  join('@google-cloud/', 'vertexai'),
  join('cohere', '-ai'),
];

const packageAlternatives = MODEL_PACKAGES.map((name) =>
  name.endsWith('/') ? `${escapeRegExp(name)}[^'"]+` : `${escapeRegExp(name)}(?:/[^'"]*)?`,
).join('|');

/*
 * Unattended runs, as a shell command and as a quoted program name with quoted arguments. Not
 * found: arguments kept in a variable away from the program name, and commands in Markdown files.
 * Lengths are bounded so a long line cannot make the scan slow.
 */
/** Space between shell words, which a backslash may carry onto the next line. */
const GAP = '(?:[^\\S\\n]|\\\\\\r?\\n)';
const COMMAND_TEXT = '(?:\\\\\\r?\\n|[^\\n]){0,1000}?';
const SHELL_VALUE = `(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s'"-]\\S*)`;
const SHELL_FLAG = `-[\\w-]+(?:=\\S*)?${GAP}+(?:${SHELL_VALUE}${GAP}+)?`;

/** A quoted program, by name or path, followed in the same statement by one quoted argument. */
const quotedRun = (program: string, args: string) =>
  new RegExp(
    `(['"\`])(?:[^'"\`\\n]*[\\\\/])?${program}(?:\\.(?:cmd|exe|ps1))?\\1[^;]{0,300}?(['"\`])(?:${args})\\2`,
  );

const MODEL_RULES: Rule[] = [
  {
    pattern: new RegExp(
      `(?<![\\w-])(?:${MODEL_HOSTS.map(escapeRegExp).join('|')})(?![\\w-]|\\.\\w)`,
      'i',
    ),
    message: 'names a model or auth host',
  },
  {
    // import x from 'p', import 'p', import('p'), require('p')
    pattern: new RegExp(`(?:from|import|require)\\s*\\(?\\s*['"](?:${packageAlternatives})['"]`),
    message: 'imports a model SDK',
  },
  {
    // package.json and package-lock.json entries
    pattern: new RegExp(`"(?:node_modules/)?(?:${packageAlternatives})"\\s*:\\s*["{]`),
    message: 'depends on a model SDK',
  },
  {
    pattern: new RegExp(`\\bclaude${GAP}+(?:${COMMAND_TEXT}${GAP})?(?:-c?p|--print)\\b`),
    message: 'runs Claude Code unattended',
  },
  { pattern: quotedRun('claude', '-c?p|--print'), message: 'runs Claude Code unattended' },
  {
    // The short form `e` is not the start of "e.g.".
    pattern: new RegExp(`\\bcodex${GAP}+(?:${SHELL_FLAG})*(?:exec\\b|e(?![\\w.-]))`),
    message: 'runs Codex unattended',
  },
  { pattern: quotedRun('codex', 'exec|e'), message: 'runs Codex unattended' },
];

/** BRIEF §2 rules 1, 3 and 5: no model SDK, no model or auth host, no unattended client runs. */
export function scanModelCalls(files: readonly SourceFile[]): Finding[] {
  return scan(
    files.filter((f) => !isProse(f.path)),
    MODEL_RULES,
  );
}

/** BRIEF §12: rules every GitHub Actions workflow follows. */
export function scanWorkflows(files: readonly SourceFile[]): Finding[] {
  const findings: Finding[] = [];
  for (const { path, text } of files) {
    if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) continue;
    const lines = text.split('\n');
    const report = (line: number, message: string) => findings.push({ path, line, message });

    const firstCode = lines.findIndex((l) => l.trim() !== '' && !l.startsWith('#'));
    const header = lines.slice(0, firstCode === -1 ? lines.length : firstCode).join('\n');
    if (!/KC-\d{3}/.test(header)) report(1, 'header comment does not name its task');
    if (!/network/i.test(header)) report(1, 'header comment does not list network use');

    if (!/^permissions:\n {2}contents: read\n(?! )/m.test(text)) {
      report(1, 'needs a top-level `permissions:` with only `contents: read`');
    }
    if (!/^concurrency:\n(?: {2}.*\n)* {2}cancel-in-progress: true$/m.test(text)) {
      report(1, 'needs top-level `concurrency` with `cancel-in-progress: true`');
    }

    const jobsAt = lines.findIndex((l) => /^jobs:/.test(l));
    let job: { name: string; line: number; timeout: boolean } | undefined;
    const closeJob = () => {
      if (job && !job.timeout) report(job.line, `job \`${job.name}\` has no \`timeout-minutes\``);
    };
    lines.forEach((content, index) => {
      const code = content.replace(/(^|\s)#.*$/, '');
      const line = index + 1;
      const uses = /^\s*(?:-\s+)?uses:\s*(\S+)/.exec(code)?.[1];
      if (uses && !uses.startsWith('./') && !/@[0-9a-f]{40}$/.test(uses)) {
        report(line, `\`${uses}\` is not pinned to a commit SHA`);
      }
      if (/\bsecrets\b/.test(code)) report(line, 'uses a secret');
      if (/^\s+permissions:/.test(code)) report(line, 'a job changes `permissions`');
      if (jobsAt === -1 || index <= jobsAt) return;
      const name = /^ {2}([\w-]+):\s*$/.exec(code)?.[1];
      if (name) {
        closeJob();
        job = { name, line, timeout: false };
      } else if (job && /^ {4}timeout-minutes:\s*\d+/.test(code)) {
        job.timeout = true;
      }
    });
    closeJob();
  }
  return findings;
}
