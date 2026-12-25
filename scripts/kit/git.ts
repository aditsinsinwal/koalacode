/**
 * KC-001. One small wrapper for reading git state.
 *
 * Purity: I/O. Runs local git commands. No network.
 */
import { spawnSync } from 'node:child_process';

/** Trimmed stdout of a git command, or undefined when it fails. */
export function git(args: string[], cwd: string): string | undefined {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : undefined;
}
