#!/usr/bin/env node
/**
 * KC-220. The plugin's hook executable: `main.ts <event>`, with the payload on stdin.
 *
 * Purity: I/O. Connects `runHook` to this process.
 * Reads: stdin, `CLAUDE_PLUGIN_DATA`, `CLAUDE_PROJECT_DIR`, whether a `.git` entry is at or above
 * the payload's folder, and through `koalacode/config` the room saved for that repository.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { loadConnection } from 'koalacode/config';
import { crashed, type Deps, type HookResult, runHook } from './hook.ts';
import { findRoot } from './repo.ts';

/** Claude Code writes the payload at once. This only stops a pipe left open from hanging us. */
const STDIN_MS = 1_000;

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

/** The folder the session is in, or the one it started in when the payload does not say. */
function folderOf(text: string): string {
  try {
    const { cwd } = JSON.parse(text);
    if (typeof cwd === 'string' && cwd !== '') return cwd;
  } catch {
    // `runHook` decides what a bad payload means.
  }
  return process.env['CLAUDE_PROJECT_DIR'] ?? process.cwd();
}

async function hook(event: string, text: string): Promise<HookResult> {
  const folder = folderOf(text);
  const connect: Deps['connect'] = async () => {
    const loaded = loadConnection(folder);
    if (loaded.ok) {
      const { serverUrl, token } = loaded.value;
      return { ok: true, value: { serverUrl, token } };
    }
    // A folder outside any repository cannot have joined a room. Git failing inside one is not that.
    const outside = loaded.code === 'notARepository' && !existsSync(join(findRoot(folder), '.git'));
    return { ok: false, code: outside ? 'notConnected' : loaded.code };
  };
  const stateDir = process.env['CLAUDE_PLUGIN_DATA'];
  if (stateDir === undefined || !isAbsolute(stateDir)) {
    // Nowhere to keep state. That only matters where there is a room.
    const connection = await connect();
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
