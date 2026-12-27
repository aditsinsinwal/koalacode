/**
 * KC-211. Runs a local program found on an absolute PATH entry.
 *
 * Purity: I/O. Starts child processes. Their output goes to the caller and nowhere else.
 * Reads: PATH from the environment it is given.
 */
import { spawnSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

/** Where the environment and platform come from, so tests can supply their own. */
export interface System {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  /** How long one program may run. The CLI leaves it out: a person may need time to unlock. */
  timeoutMs?: number;
}

/** Long enough for someone to unlock a keychain, short enough that nothing hangs for good. */
const TIMEOUT_MS = 60_000;

/** Relative PATH entries are skipped, so a file in a repository is never run by its name. */
export function findProgram(name: string, env: NodeJS.ProcessEnv): string | undefined {
  for (const dir of (env['PATH'] ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    try {
      accessSync(join(dir, name), constants.X_OK);
      return join(dir, name);
    } catch {}
  }
  return undefined;
}

export interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Secrets go in `input`, never in `args`, which other processes on the machine can read. */
export function runProgram(
  program: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  options: { input?: string; cwd?: string; timeoutMs?: number | undefined } = {},
): Ran {
  const result = spawnSync(program, args, {
    env,
    encoding: 'utf8',
    input: options.input ?? '',
    cwd: options.cwd,
    timeout: options.timeoutMs ?? TIMEOUT_MS,
  });
  return result.error
    ? { status: null, stdout: '', stderr: '' }
    : { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
