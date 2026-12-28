/**
 * KC-261. docs/troubleshooting.md quotes the sentences that koalacode prints. Each quote must still
 * occur in the source, so a changed sentence cannot leave the page pointing at nothing.
 *
 * Purity: reads repository files. No network.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type LocalCode, localError } from '../src/errors.ts';

const root = join(import.meta.dirname, '..', '..', '..');
const page = readFileSync(join(root, 'docs', 'troubleshooting.md'), 'utf8');

/** Where the printed sentences live: the CLI, the MCP server, the adapters and core's catalogue. */
function sources(): string {
  const files: string[] = [join(root, 'packages', 'core', 'src', 'messages.ts')];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) files.push(path);
    }
  };
  for (const name of readdirSync(join(root, 'packages'))) {
    if (name === 'cli' || name === 'mcp' || name.startsWith('adapter-')) {
      walk(join(root, 'packages', name, 'src'));
    }
  }
  // As printed: escaped backticks and quotes in the source are plain ones on screen.
  return files
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n')
    .replaceAll('\\`', '`')
    .replaceAll("\\'", "'");
}

/** Every `> ` line outside code blocks. `{name}` marks a part that changes. */
function quotedLines(markdown: string): string[] {
  const quotes: string[] = [];
  let fenced = false;
  for (const line of markdown.split('\n')) {
    if (line.trimStart().startsWith('```')) fenced = !fenced;
    else if (!fenced && line.startsWith('> ') && line.trim().length > 2) quotes.push(line.slice(2));
  }
  return quotes;
}

/** The fixed pieces of each sentence, without the parts that change. Short pieces are dropped. */
function fixedPieces(quote: string): string[] {
  return quote
    .split(/(?<=[.?!])\s+(?=[A-Z`{])/)
    .flatMap((sentence) => sentence.split(/\{[a-z][a-z -]*\}/))
    .filter((piece) => (piece.match(/[A-Za-z0-9]/g) ?? []).length >= 3);
}

test('the page quotes enough sentences to be useful', () => {
  assert.ok(quotedLines(page).length >= 100, `only ${quotedLines(page).length} quoted lines`);
});

test('every sentence the page quotes is still printed somewhere', () => {
  const text = sources();
  const missing = quotedLines(page).flatMap((quote) =>
    fixedPieces(quote)
      .filter((piece) => !text.includes(piece))
      .map((piece) => `${JSON.stringify(piece)} in: ${quote}`),
  );
  assert.deepEqual(missing, []);
});

test('every local error the koala command prints is on the page', () => {
  const codes: LocalCode[] = [
    'notConnected',
    'tokenMissing',
    'notARepository',
    'gitUnavailable',
    'configDirUnusable',
    'configInRepository',
    'configInvalid',
    'tokenFileExposed',
    'keychainUnavailable',
    'tokenStoreFailed',
    'invalidInput',
    'sessionUnusable',
    'agentShell',
    'internal',
  ];
  // A code added to errors.ts and not to this list fails here, so the list cannot fall behind.
  const errors = readFileSync(join(root, 'packages/cli/src/errors.ts'), 'utf8');
  const table = errors.slice(
    errors.indexOf('const LOCAL'),
    errors.indexOf('\n};', errors.indexOf('const LOCAL')),
  );
  const declared = [...table.matchAll(/^ {2}(\w+): /gm)].map((match) => match[1]);
  assert.deepEqual([...declared].sort(), [...codes].sort());
  const quoted = quotedLines(page);
  for (const code of codes) {
    const { message, next } = localError(code);
    assert.ok(quoted.includes(message), `${code}: ${message}`);
    assert.ok(quoted.includes(next), `${code}: ${next}`);
  }
});

test('the parts that change are left out, and short pieces are dropped', () => {
  assert.deepEqual(fixedPieces('{holder} holds {globs} until {time}.'), [' holds ', ' until ']);
  assert.deepEqual(fixedPieces('`{field}` is too long. Shorten it and try again.'), [
    '` is too long.',
    'Shorten it and try again.',
  ]);
  assert.deepEqual(quotedLines('> a\n```\n> b\n```\n>\n> c'), ['a', 'c']);
});
