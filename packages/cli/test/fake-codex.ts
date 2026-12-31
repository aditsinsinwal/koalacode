/**
 * KC-292. Stand-ins for `codex` and the two programs Codex starts for koalacode, in a sandbox.
 * `koala connect codex` only looks for them on PATH: the fake `codex` logs any argv it is started
 * with, so a test can check that it never was, and then fails.
 *
 * Purity: I/O. Writes only inside the sandbox.
 * Reads: its own log.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sandbox } from './sandbox.ts';

const FAKE = `
const fs = require('node:fs');
const path = require('node:path');
const dir = path.join(path.dirname(process.argv[1]), '..');
fs.appendFileSync(path.join(dir, 'codex-calls.log'), JSON.stringify(process.argv.slice(2)) + '\\n');
process.exit(1);
`;

export function fakeCodex(box: Sandbox, programs = ['koalacode-codex-hook', 'koalacode-mcp']) {
  for (const name of ['codex', ...programs]) {
    const program = join(box.bin, name);
    writeFileSync(program, `#!${process.execPath}\n${FAKE}`);
    chmodSync(program, 0o755);
  }
  const log = join(box.root, 'codex-calls.log');
  /** Every argv a fake was started with. koala should start none of them. */
  const calls = (): string[] => {
    if (!existsSync(log)) return [];
    return readFileSync(log, 'utf8').trim().split('\n');
  };
  return { calls };
}
