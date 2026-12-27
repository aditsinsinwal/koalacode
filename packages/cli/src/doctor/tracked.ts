/**
 * KC-232. Checks the index and the working copies of tracked files for room tokens.
 *
 * Purity: I/O. Runs git locally.
 * Reads: PATH, the repository index and tracked files, excluding client sign-in files.
 */
import { closeSync, constants, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../cli.ts';
import { findProgram, runProgram } from '../config/tool.ts';
import type { Check } from '../doctor.ts';
import { EXIT } from '../errors.ts';

const step = 'tracked files';
const pattern = 'kc_[A-Za-z0-9_-]{32}';
const token = new RegExp(pattern);
const paths = [
  ':/',
  ...['*credentials*.json', 'auth.json', '.claude.json'].map(
    (name) => `:(top,glob,exclude,icase)**/${name}`,
  ),
];

const exposed: Check = {
  step,
  result: 'failed',
  exit: EXIT.refused,
  message: 'A tracked file appears to contain a koala room token.',
  next: 'Revoke the token and remove it from the file and git history.',
};
const incomplete: Check = {
  step,
  result: 'not_run',
  exit: EXIT.notSetUp,
  message: 'koala could not check all tracked files.',
  next: 'Check that git is installed and run `koala doctor` in a readable repository.',
};

function containsToken(file: string, buffer: Buffer) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || realpathSync(file) !== file) return false;
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    let tail = '';
    for (;;) {
      const count = readSync(fd, buffer);
      if (!count) return false;
      const text = tail + buffer.toString('latin1', 0, count);
      if (token.test(text)) return true;
      // Keep any partial match across a chunk boundary.
      tail = text.slice(-34);
    }
  } finally {
    closeSync(fd);
  }
}

export function checkTracked({ cwd, env }: Pick<Context, 'cwd' | 'env'>): Check {
  const git = findProgram('git', env);
  if (!git) return incomplete;
  const run = (...args: string[]) =>
    runProgram(git, args, { ...env, GIT_NO_LAZY_FETCH: '1' }, { cwd });
  const staged = run('grep', '--cached', '-q', '-a', '-E', pattern, '--', ...paths);
  if (staged.status === 0) return exposed;
  if (staged.status !== 1 || staged.stderr) return incomplete;
  const root = run('rev-parse', '--show-toplevel');
  const files = run('ls-files', '--full-name', '-z', '--', ...paths);
  if (root.status !== 0 || files.status !== 0) return incomplete;
  try {
    const dir = realpathSync(root.stdout.replace(/\n$/, ''));
    const buffer = Buffer.alloc(65536);
    for (const name of files.stdout.split('\0')) {
      if (name && containsToken(join(dir, name), buffer)) return exposed;
    }
  } catch {
    return incomplete;
  }
  return { step, result: 'passed', message: 'No koala room token was found in tracked files.' };
}
