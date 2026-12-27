#!/usr/bin/env node
/**
 * KC-211. The `koalacode-mcp` executable: the MCP server joined to this folder's stored room.
 *
 * Purity: I/O. Connects the server to this process.
 * Reads: the environment, and through `koalacode/config` the room saved for this repository.
 */
import { loadConnection } from 'koalacode/config';
import { localError } from 'koalacode/errors';
import { type Connect, runServer } from './index.ts';

/** Claude Code names the project. Other clients start the server in the project's folder. */
const folder = process.env['CLAUDE_PROJECT_DIR'] ?? process.cwd();

const connect: Connect = async () => {
  const loaded = loadConnection(folder);
  if (!loaded.ok) {
    const { code, message, next } = localError(loaded.code);
    return { ok: false, error: { code, params: {}, message, next } };
  }
  const { serverUrl, token } = loaded.value;
  return { ok: true, value: { serverUrl, token } };
};

await runServer({ connect, env: process.env, input: process.stdin, output: process.stdout });
