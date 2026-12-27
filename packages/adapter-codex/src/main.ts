#!/usr/bin/env node
/**
 * KC-221. Codex command hook.
 * Purity: I/O. Reads stdin, the current repository's Koala connection and hook state.
 */
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadConnection } from 'koalacode/config';
import { runHook } from './index.ts';

let input = '';
for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
const result = await runHook(process.argv[2] ?? '', input, {
  connect: async () => loadConnection(process.cwd()),
  env: {},
  now: Date.now,
  randomId: randomUUID,
  stateDir: join(homedir(), '.koalacode', 'hooks'),
});
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.exitCode;
