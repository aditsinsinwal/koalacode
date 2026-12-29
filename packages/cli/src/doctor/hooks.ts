/**
 * KC-232. Test the installed hook with a fresh session id that must come back in the reply.
 *
 * Purity: I/O. Runs a child in a temporary folder.
 * Reads: installed adapter packages and the child's output.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import type { Context } from '../cli.ts';
import type { Check } from '../doctor.ts';
import { EXIT } from '../errors.ts';
import { type Adapter, installedAdapters } from './install.ts';

const probe = fileURLToPath(new URL('./probe.ts', import.meta.url));

function fires(entry: string, timeout = 2000): boolean {
  const cwd = mkdtempSync(join(tmpdir(), 'koala-doctor-'));
  try {
    const id = randomUUID();
    const event = {
      hook_event_name: 'PreToolUse',
      session_id: id,
      cwd,
      tool_name: 'mcp__plugin_koala_koala__room_brief',
      tool_input: {},
    };
    const child = spawnSync(process.execPath, [probe, entry], {
      cwd,
      env: {},
      input: JSON.stringify(event),
      encoding: 'utf8',
      timeout,
      killSignal: 'SIGKILL',
      maxBuffer: 16384,
    });
    if (child.status !== 0 || child.stderr) return false;
    const expected = {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: { koala_session_id: id },
      },
    };
    return isDeepStrictEqual(JSON.parse(child.stdout), expected);
  } catch {
    return false;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export async function checkHooks(
  context: Context,
  adapters: Adapter[] = installedAdapters(),
): Promise<Check[]> {
  if (adapters.length === 0) {
    return [
      {
        step: 'hooks',
        result: 'not_applicable',
        message: 'There are no installed adapters to test.',
      },
    ];
  }
  const checks = adapters.map<Check>(({ name, entry }) => {
    const step = `${name} hook`;
    if (name !== 'claude-code') {
      return {
        step,
        result: 'not_run',
        message:
          'The Codex hook was not tested, because the dry run only covers the Claude Code handler.',
        next: 'Run /hooks in Codex to check that the koalacode hooks are listed and accepted.',
      };
    }
    if (fires(entry, context.timeoutMs)) {
      return {
        step,
        result: 'passed',
        message: 'The Claude Code package handler answered a dry-run event.',
      };
    }
    return {
      step,
      result: 'failed',
      message: 'The Claude Code hook handler did not answer the dry-run event correctly.',
      next: 'Reinstall the Claude Code adapter and run `koala doctor` again.',
      exit: EXIT.notSetUp,
    };
  });
  if (adapters.some(({ name }) => name === 'claude-code')) {
    checks.push({
      step: 'claude-code hook registration',
      result: 'not_run',
      message:
        'Claude Code hook registration was not checked because the dry run only tests the package handler.',
      next: 'Use /hooks in Claude Code to confirm koalacode is registered before relying on it.',
    });
  }
  return checks;
}
