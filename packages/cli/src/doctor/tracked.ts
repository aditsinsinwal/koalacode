/**
 * KC-232. Checks the index and the working copies of tracked files for room tokens.
 *
 * Purity: I/O. Runs git locally.
 * Reads: PATH, the repository index and tracked files, excluding client sign-in files.
 */

import { spawnSync } from 'node:child_process';
import { closeSync, constants, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import type { Context } from '../cli.ts';
import { findProgram } from '../config/tool.ts';
import type { Check } from '../doctor.ts';
import { EXIT } from '../errors.ts';

const step = 'tracked files';
const pattern = 'kc_[A-Za-z0-9_-]{32}';
const token = new RegExp(pattern);
const sensitive = ['*credentials*.json', 'auth.json*', '.claude.json*'];
const exclusions = sensitive.map((name) => `:(top,glob,exclude,icase)**/${name}`);
const signIn = sensitive.map(
  (glob) => new RegExp(`^${glob.replaceAll('.', '\\.').replaceAll('*', '.*')}$`, 'is'),
);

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

function containsToken(file: Buffer, buffer: Buffer) {
  const parent = file.subarray(0, file.lastIndexOf(47));
  if (!realpathSync.native(parent, { encoding: 'buffer' }).equals(parent)) return undefined;
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return undefined;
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
  const gitEnv: NodeJS.ProcessEnv = { ...env, GIT_NO_LAZY_FETCH: '1' };
  for (const flag of ['LITERAL', 'GLOB', 'NOGLOB', 'ICASE']) delete gitEnv[`GIT_${flag}_PATHSPECS`];
  const run = (...args: string[]) =>
    spawnSync(git, args, { cwd, env: gitEnv, maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
  const staged = run('grep', '--cached', '-q', '-a', '-E', pattern, '--', ':/', ...exclusions);
  if (staged.status === 0) return exposed;
  if (staged.status !== 1 || staged.stderr.length) return incomplete;
  const root = run('rev-parse', '--show-toplevel');
  const files = run('ls-files', '--full-name', '-z', '--', ':/');
  if (root.status !== 0 || files.status !== 0 || !root.stdout.length) return incomplete;
  const dir = root.stdout.subarray(0, -1);
  const slash = Buffer.from('/');
  const buffer = Buffer.alloc(65536);
  let skipped = 0;
  const reasons = new Set<string>();
  for (let start = 0; start < files.stdout.length; ) {
    const end = files.stdout.indexOf(0, start);
    if (end < 0) return incomplete;
    const name = files.stdout.subarray(start, end);
    start = end + 1;
    const base = name.subarray(name.lastIndexOf(47) + 1).toString('latin1');
    if (signIn.some((pattern) => pattern.test(base))) {
      reasons.add('possible sign-in files');
    } else {
      try {
        const found = containsToken(Buffer.concat([dir, slash, name]), buffer);
        if (found) return exposed;
        if (found === false) continue;
        reasons.add('links, missing files or non-regular files');
      } catch {
        reasons.add('unreadable paths');
      }
    }
    skipped++;
  }
  if (skipped)
    return {
      ...incomplete,
      message: `Skipped ${skipped} tracked ${skipped === 1 ? 'path' : 'paths'} because of ${[...reasons].join(' and ')}.`,
      next: 'Review the skipped paths safely before sharing the repository.',
    };
  return {
    step,
    result: 'passed',
    message: 'No koala room token was found (only tracked files were checked).',
  };
}
