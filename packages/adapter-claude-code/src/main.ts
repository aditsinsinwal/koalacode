#!/usr/bin/env node
/**
 * KC-220. The plugin's hook executable: `main.ts <event>`, with the payload on stdin.
 *
 * Purity: I/O. Connects `runHook` to this process.
 * Reads: stdin, `CLAUDE_PLUGIN_DATA`, `CLAUDE_PROJECT_DIR`, the `.git` entries that `findRoom`
 * looks for, and through `koalacode/config` the room saved for each repository it tries.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { loadConnection } from 'koalacode/config';
import { crashed, type Deps, type HookResult, runHook } from './hook.ts';
import { findRoot } from './repo.ts';
import { findRoom } from './room.ts';

/** Claude Code writes the payload at once. This only stops a pipe left open from hanging us. */
const STDIN_MS = 1_000;
/**
 * How long after the hook starts all of its lookups must be done. Every run of git or the keychain
 * gets only what is left of this one budget, however many folders are tried. The lookups block the
 * hook while they run, so this keeps the whole hook well inside the 5 seconds Claude Code gives it.
 * A run still going when the budget ends is stopped. Inside a repository that counts as a failed
 * lookup, and the room's fail mode decides.
 */
const LOOKUP_MS = 2_000;
const lookupsEnd = Date.now() + LOOKUP_MS;

/** What has arrived by the deadline. A payload cut short does not parse, so it fails safe. */
function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const done = () => {
      clearTimeout(timer);
      process.stdin.destroy();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const timer = setTimeout(done, STDIN_MS);
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', done);
    process.stdin.on('error', done);
  });
}

const connect: Deps['connect'] = async (root) => {
  const system = {
    env: process.env,
    platform: process.platform,
    // Read as each program starts. At least 1 ms, since 0 would mean no limit at all.
    get timeoutMs() {
      return Math.max(1, lookupsEnd - Date.now());
    },
  };
  const loaded = loadConnection(root, system);
  if (loaded.ok) {
    const { serverUrl, token } = loaded.value;
    return { ok: true, value: { serverUrl, token } };
  }
  // A folder outside any repository cannot have joined a room. Git failing inside one is not that.
  const outside = loaded.code === 'notARepository' && !existsSync(join(findRoot(root), '.git'));
  return { ok: false, code: outside ? 'notConnected' : loaded.code };
};

async function hook(event: string, text: string): Promise<HookResult> {
  const stateDir = process.env['CLAUDE_PLUGIN_DATA'];
  if (stateDir === undefined || !isAbsolute(stateDir)) {
    // Nowhere to keep state. That only matters where there is a room.
    const projectDir = process.env['CLAUDE_PROJECT_DIR'];
    const { connection } = await findRoom(text, projectDir, process.cwd(), connect);
    if (!connection.ok && connection.code === 'notConnected') {
      return { exitCode: 0, stdout: '', stderr: '' };
    }
    return crashed(event, text);
  }
  return runHook(event, text, {
    connect,
    env: process.env,
    stateDir,
    now: Date.now,
    randomId: randomUUID,
  });
}

const event = process.argv[2] ?? '';
const text = await readStdin();
const result = await hook(event, text).catch(() => crashed(event, text));
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.exitCode;
