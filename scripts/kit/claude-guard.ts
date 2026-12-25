/**
 * KC-001. Claude Code PreToolUse hook. Reads the hook payload on stdin and blocks the call with
 * exit code 2 when guard.ts denies it. An unreadable payload is blocked too.
 *
 * Purity: I/O shell around guard.ts. Reads stdin and local git state. No network.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { git } from './git.ts';
import { checkCommand } from './guard.ts';

function block(message: string): never {
  process.stderr.write(`koalacode guard: ${message}\n`);
  process.exit(2);
}

function readPayload(): { command: string; cwd: string } | undefined {
  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    return undefined;
  }
  if (typeof payload !== 'object' || payload === null) return undefined;
  const { tool_input: input, cwd } = payload as { tool_input?: unknown; cwd?: unknown };
  if (typeof input !== 'object' || input === null || typeof cwd !== 'string') return undefined;
  const { command } = input as { command?: unknown };
  return typeof command === 'string' ? { command, cwd } : undefined;
}

const payload = readPayload();
if (!payload) block('could not read the hook payload, so the command is blocked.');

const projectDir = process.env['CLAUDE_PROJECT_DIR'] ?? payload.cwd;
const roots = (git(['worktree', 'list', '--porcelain'], projectDir) ?? '')
  .split('\n')
  .filter((line) => line.startsWith('worktree '))
  .map((line) => line.slice('worktree '.length));

const verdict = checkCommand(payload.command, {
  cwd: payload.cwd,
  worktreeRoots: roots,
  home: homedir(),
  branchOf: (dir) => git(['branch', '--show-current'], dir),
});
if (!verdict.ok) block(`${verdict.reason} [${verdict.code}]`);
