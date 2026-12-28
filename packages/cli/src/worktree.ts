/**
 * KC-240. The local git side of `koala task`: branches, worktrees and what a handoff names.
 *
 * Purity: I/O. Runs local git. No network.
 * Reads: the repository the folder belongs to, and nothing else.
 *
 * It creates a branch and a worktree, and never commits, pushes, merges, fetches, resets or deletes.
 */
import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { cleanLine } from '@koalacode/core';
import { findProgram, runProgram } from './config/tool.ts';

export interface Git {
  /** Runs git in `cwd`. `ok` is false when git fails or cannot be started. `err` is its stderr. */
  run: (args: readonly string[], cwd: string) => { ok: boolean; out: string; err: string };
}

export function findGit(env: NodeJS.ProcessEnv): Git | undefined {
  const program = findProgram('git', env);
  if (!program) return undefined;
  return {
    run: (args, cwd) => {
      const ran = runProgram(program, args, env, { cwd });
      return { ok: ran.status === 0, out: ran.stdout.replace(/\n$/, ''), err: ran.stderr };
    },
  };
}

export interface Worktree {
  path: string;
  /** `null` when its HEAD is detached. */
  branch: string | null;
  /** Locked, so `git worktree prune` leaves it. */
  locked: boolean;
}

/** Every worktree of the repository. The main one comes first, as git lists it. */
export function listWorktrees(git: Git, cwd: string): Worktree[] | undefined {
  const listed = git.run(['worktree', 'list', '--porcelain', '-z'], cwd);
  if (!listed.ok) return undefined;
  const found: Worktree[] = [];
  for (const line of listed.out.split('\0')) {
    if (line.startsWith('worktree ')) {
      found.push({ path: line.slice(9), branch: null, locked: false });
    }
    const last = found.at(-1);
    if (last && line.startsWith('branch refs/heads/')) last.branch = line.slice(18);
    if (last && (line === 'locked' || line.startsWith('locked '))) last.locked = true;
  }
  return found;
}

export const branchExists = (git: Git, cwd: string, branch: string) =>
  git.run(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], cwd).ok;

export const validBranch = (git: Git, cwd: string, branch: string) =>
  git.run(['check-ref-format', '--branch', branch], cwd).ok;

/** Where a task's worktree goes unless the member says: next to the main worktree. */
export function defaultWorktreePath(main: string, taskId: string): string {
  return join(dirname(main), `${basename(main)}-${taskId}`);
}

export type Placement =
  | { kind: 'reuse'; path: string }
  | { kind: 'create'; path: string; newBranch: boolean }
  | { kind: 'elsewhere'; path: string }
  | { kind: 'taken'; path: string }
  | { kind: 'missing'; path: string; locked: boolean };

/**
 * The same folder however it is reached: symbolic links in it, or in the folders above a folder that
 * does not exist yet, are followed. Git lists worktrees by such a path.
 */
function canonical(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync(full);
  } catch {
    const parent = dirname(full);
    return parent === full ? full : join(canonical(parent), basename(full));
  }
}

/**
 * Decides, without changing anything, where the task's branch is or will be checked out.
 * A branch already checked out is used where it is. A folder that exists is never written into.
 * A worktree git still lists after its folder was deleted is reported, never taken for one there.
 * A worktree is there when its folder has a `.git`. Git lists the folder its own record names, so
 * this also finds what git calls prunable, and a locked worktree, which git never calls so. Folders are compared as `canonical` paths, so a path through a symbolic link
 * finds the worktree git made there.
 */
export function placeWorktree(
  git: Git,
  cwd: string,
  worktrees: readonly Worktree[],
  branch: string,
  wanted: string | undefined,
  fallback: string,
  exists: (path: string) => boolean,
): Placement {
  const target = canonical(wanted === undefined ? fallback : resolve(cwd, wanted));
  const gone = (tree: Worktree) => !exists(join(tree.path, '.git'));
  const missing = (tree: Worktree) => ({
    kind: 'missing' as const,
    path: tree.path,
    locked: tree.locked,
  });
  const current = worktrees.find((tree) => tree.branch === branch);
  if (current && gone(current)) return missing(current);
  const stale = worktrees.find((tree) => gone(tree) && canonical(tree.path) === target);
  if (stale) return missing(stale);
  if (current) {
    if (wanted === undefined || canonical(current.path) === target) {
      return { kind: 'reuse', path: current.path };
    }
    return { kind: 'elsewhere', path: current.path };
  }
  if (exists(target)) return { kind: 'taken', path: target };
  return { kind: 'create', path: target, newBranch: !branchExists(git, cwd, branch) };
}

/**
 * `git worktree add`. A new branch starts at the commit `cwd` has checked out. On failure, `said` is
 * what git wrote to stderr, made safe to show.
 */
export function addWorktree(
  git: Git,
  cwd: string,
  placement: Extract<Placement, { kind: 'create' }>,
  branch: string,
): { ok: true } | { ok: false; said: string } {
  const args = placement.newBranch
    ? ['worktree', 'add', '--quiet', '-b', branch, placement.path, 'HEAD']
    : ['worktree', 'add', '--quiet', placement.path, branch];
  const ran = git.run(args, cwd);
  return ran.ok ? { ok: true } : { ok: false, said: safeOutput(ran.err) };
}

/** At most this many characters of git's output are shown. */
const SHOWN = 400;

/**
 * Output of git, or of a hook git ran, as one line of plain text: escape sequences and control
 * characters removed, lines joined, and cut to `SHOWN` characters.
 */
export const safeOutput = (text: string): string => cleanLine(text, SHOWN);

export interface Here {
  /** The top folder of the worktree `cwd` is in. */
  top: string;
  branch: string | null;
  /** `null` before the first commit. */
  commit: string | null;
  /** Files with changes that are not committed. */
  uncommitted: number;
  /** Commits on this branch that no other local branch has, newest first, at most 20. */
  commits: string[];
  /** The file the handoff is drafted in. git keeps it out of commits, as with COMMIT_EDITMSG. */
  draftFile: string;
}

export function describeHere(git: Git, cwd: string): Here | undefined {
  const top = git.run(['rev-parse', '--show-toplevel'], cwd);
  const draft = git.run(
    ['rev-parse', '--path-format=absolute', '--git-path', 'KOALA_HANDOFF'],
    cwd,
  );
  if (!top.ok || !draft.ok) return undefined;
  const symbolic = git.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], cwd);
  const branch = symbolic.ok && symbolic.out !== '' ? symbolic.out : null;
  const head = git.run(['rev-parse', '--verify', '--quiet', 'HEAD'], cwd);
  const commit = head.ok && /^[0-9a-f]{7,64}$/.test(head.out) ? head.out : null;
  const status = git.run(['status', '--porcelain', '-z', '--untracked-files=all'], cwd);
  const uncommitted = status.ok ? status.out.split('\0').filter(Boolean).length : 0;
  // `--branches` matches names without `refs/heads/`, so the exclusion names the branch alone.
  const others = branch === null ? [] : [`--exclude=${branch}`];
  const log =
    commit === null
      ? { ok: false, out: '' }
      : git.run(
          ['log', '-n', '20', '--format=%h %s', 'HEAD', '--not', ...others, '--branches'],
          cwd,
        );
  const commits = log.ok ? log.out.split('\n').filter(Boolean) : [];
  return { top: top.out, branch, commit, uncommitted, commits, draftFile: draft.out };
}
