/**
 * KC-232. Send a synthetic event through the installed Claude Code adapter.
 *
 * Purity: child process I/O.
 * Reads: the adapter, stdin and an empty temporary folder. No room connection.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const entry = process.argv[2];
if (!entry) throw new Error('Missing adapter entry');
const { runHook } = (await import(entry)) as typeof import('@koalacode/adapter-claude-code');
const result = await runHook('PreToolUse', readFileSync(0, 'utf8'), {
  connect: async () => ({ ok: false, code: 'offline' }),
  env: {},
  stateDir: process.cwd(),
  now: Date.now,
  randomId: randomUUID,
});
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.exitCode;
