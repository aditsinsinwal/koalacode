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
 * The most git or the keychain may take for one lookup. The lookup cannot be interrupted, so this
 * keeps the whole hook well inside the 5 seconds Claude Code gives it. A keychain that has not
 * answered by then counts as unavailable, and the room's fail mode decides.
 */
const LOOKUP_MS = 2_000;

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
  const system = { env: process.env, platform: process.platform, timeoutMs: LOOKUP_MS };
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
