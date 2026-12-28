/**
 * Issue #122. The steps of one task as a small state machine: where a branch stands, and the one
 * thing to do next. `scripts/kc next` prints it, so a session that starts or resumes does not have
 * to work it out again.
 *
 * Purity: pure. Reads: only its arguments.
 */

export interface FlowState {
  /** Undefined when HEAD is detached, as it is when a verifier checks out a pull request. */
  branch: string | undefined;
  /** `KC-nnn` or `issue-N`, from the branch name. */
  task: string | undefined;
  dirty: boolean;
  /** Commits here that `origin/main` lacks, and the reverse. Undefined when `origin/main` is unknown. */
  ahead: number | undefined;
  behind: number | undefined;
  /** The last `scripts/kc verify` of exactly this commit on a clean tree. */
  verify: 'none' | 'failed' | 'fast' | 'full';
  failedChecks: readonly string[];
  /** Whether the branch's upstream is at this commit. Undefined when it has no upstream. */
  pushed: boolean | undefined;
}

export type StepId =
  | 'start'
  | 'name'
  | 'fetch'
  | 'build'
  | 'commit'
  | 'verify'
  | 'fix'
  | 'push'
  | 'wait'
  | 'verify-pr'
  | 'record';

export interface Step {
  id: StepId;
  next: string;
}

/** Task ids that records and pull request bodies accept. */
export const TASK_ID = /KC-\d{3}|issue-\d+/;

/** `KC-001` stays as it is, and `issue-12` becomes `Issue #12`, as commit subjects are written. */
export const commitPrefix = (task: string): string => task.replace(/^issue-/, 'Issue #');

export function nextStep(state: FlowState): Step {
  const task = commitPrefix(state.task ?? 'KC-nnn');
  if (state.branch === undefined) {
    if (state.verify === 'failed' && !state.dirty) {
      return {
        id: 'record',
        next: `Checks failed for this commit: ${state.failedChecks.join(', ') || 'unknown'}. That is a finding. \`scripts/kc record <task> --stdout\` prints a record that says so.`,
      };
    }
    return state.verify === 'full' && !state.dirty
      ? {
          id: 'record',
          next: 'Every check has run for this commit. `scripts/kc record <task> --stdout` prints the record from that run, without running the checks again.',
        }
      : {
          id: 'verify-pr',
          next: 'HEAD is detached, as when verifying a pull request. Run `scripts/kc verify`, then `scripts/kc record <task> --stdout`.',
        };
  }
  if (state.branch === 'main') {
    return {
      id: 'start',
      next: 'Nothing is built on `main`. Start a task in its own worktree: `git worktree add <folder> -b <lane>/KC-nnn-short-name origin/main`.',
    };
  }
  if (state.task === undefined) {
    return {
      id: 'name',
      next: 'Name the branch `<lane>/KC-nnn-short-name` or `<lane>/issue-N-short-name`: `git branch -m <name>`.',
    };
  }
  if (state.ahead === undefined) {
    return { id: 'fetch', next: '`origin/main` is not known here. Run `git fetch origin`.' };
  }
  if (state.dirty) {
    return {
      id: 'commit',
      next: `Finish the change. Run \`scripts/kc test <file>\` on the tests you touched, then commit as \`${task}: <summary>\`.`,
    };
  }
  if (state.ahead === 0) {
    return {
      id: 'build',
      next: 'No commits yet. Write the failing test first, then the code. `scripts/kc test <file>` runs one test file.',
    };
  }
  if (state.verify === 'none') {
    return { id: 'verify', next: 'Run `scripts/kc verify --fast` on this commit.' };
  }
  if (state.verify === 'failed') {
    const one = state.failedChecks[0] ?? '<check>';
    return {
      id: 'fix',
      next: `Fix what failed: ${state.failedChecks.join(', ') || 'unknown'}. \`scripts/kc verify --only ${one}\` runs one check again.`,
    };
  }
  if (state.pushed !== true) {
    return {
      id: 'push',
      next: 'Push the branch and open a draft pull request against `main`. `scripts/kc handoff` drafts the body. If the change adds or touches a gate, run `scripts/kc mutants --only <pattern>` first.',
    };
  }
  return {
    id: 'wait',
    next: 'Pushed. CI runs every check, and the other lane verifies. Only the owner merges. Whether a pull request is open is not known here: `gh pr view`.',
  };
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** One line per fact, then the step. Anything git could not tell is written as unknown. */
export function renderNext(state: FlowState): string {
  const step = nextStep(state);
  const main =
    state.ahead === undefined || state.behind === undefined
      ? 'unknown: no `origin/main` here'
      : `${plural(state.ahead, 'commit')} ahead of origin/main, ${state.behind} behind, as of the last fetch`;
  const verify = {
    none: 'no result for this commit on a clean tree',
    failed: `failed for this commit: ${state.failedChecks.join(', ') || 'unknown'}`,
    fast: 'the fast checks passed for this commit',
    full: 'every check that can run passed for this commit',
  }[state.verify];
  const pushed =
    state.pushed === undefined
      ? 'no upstream branch'
      : state.pushed
        ? 'yes'
        : 'no, upstream differs';
  const rows: Array<[string, string]> = [
    ['branch', state.branch ?? 'detached'],
    ['task', state.task ?? 'unknown'],
    ['tree', state.dirty ? 'uncommitted changes' : 'clean'],
    ['main', main],
    ['verify', verify],
    ['pushed', pushed],
    ['step', step.id],
    ['next', step.next],
  ];
  return `${rows.map(([name, value]) => `${name.padEnd(8)}${value}`).join('\n')}\n`;
}
