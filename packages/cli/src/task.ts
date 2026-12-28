/**
 * KC-240. `koala task start <task>`, `koala task finish [<task>]` and `koala task give-back <task>`:
 * a branch and a worktree per task (brief §4, "Worktrees").
 *
 * Purity: I/O. Runs local git and the member's own editor, and calls the room through the client.
 * Reads: the repository, the saved connection, the handoff draft and the room's replies.
 *
 * It never commits, pushes or merges for anyone. A start that fails is never undone for the member:
 * it stops and says what was done. Every subcommand changes what other members see, so an agent
 * session is refused before anything runs. A task field this koala cannot read, or a
 * task state it does not know, stops the command: it is never taken for a value it might be.
 */

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { type Lease, TASK_STATES, type Task } from '@koalacode/core';
import type { Command, Context, Outcome } from './cli.ts';
import { type Client, type ClientResult, createClient } from './client/index.ts';
import { type Connection, loadConnection } from './config/index.ts';
import { type CliError, EXIT, localError, printable, roomError, usageError } from './errors.ts';
import {
  addWorktree,
  branchExists,
  defaultWorktreePath,
  describeHere,
  findGit,
  type Git,
  listWorktrees,
  placeWorktree,
  validBranch,
} from './worktree.ts';

/** A person is waiting, so this is longer than a hook's deadline. */
const TIMEOUT_MS = 10_000;
/** 100 tasks a page. Past this many pages the task is reported as not found, never guessed. */
const MAX_PAGES = 200;
const USAGE =
  'Run `koala task start <task>`, `koala task finish` or `koala task give-back <task>`.';

const failure = (code: string, message: string, next: string, exit: number = EXIT.refused) =>
  ({ ok: false, error: { code, params: {}, message, next, exit } }) satisfies Outcome;
const fromRoom = (error: Parameters<typeof roomError>[0]): Outcome => ({
  ok: false,
  error: roomError(error),
});
const shown = (text: string) => `\`${printable(text)}\``;
/** Quotes for a POSIX shell. */
const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

// -- Reading tasks ------------------------------------------------------------------------------

type Reading =
  | { kind: 'task'; task: Task }
  | { kind: 'unreadable' }
  | { kind: 'missing' }
  | { kind: 'error'; outcome: Outcome };

const isStringOrNull = (value: unknown) => value === null || typeof value === 'string';

/** Only the fields `koala task` relies on are checked. Anything else is ignored, as api-v1 asks. */
function readable(value: unknown): value is Task {
  if (typeof value !== 'object' || value === null) return false;
  const task = value as Record<string, unknown>;
  return (
    typeof task['id'] === 'string' &&
    typeof task['title'] === 'string' &&
    typeof task['state'] === 'string' &&
    isStringOrNull(task['assigneeId']) &&
    isStringOrNull(task['branch']) &&
    Array.isArray(task['globs']) &&
    task['globs'].every((glob) => typeof glob === 'string')
  );
}

/** api-v1 has no `GET /v1/tasks/{id}`, so this pages through the list. */
async function findTasks(
  client: Client,
  query: { assigneeId?: string },
  wanted: (task: unknown) => boolean,
): Promise<{ ok: true; value: unknown[] } | { ok: false; outcome: Outcome }> {
  const found: unknown[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const listed: ClientResult<{ items: unknown[]; nextCursor: string | null }> = await client.call(
      'GET /v1/tasks',
      {
        query: cursor === null ? query : { ...query, cursor },
      },
    );
    if (!listed.ok) return { ok: false, outcome: fromRoom(listed.error) };
    found.push(...listed.value.items.filter(wanted));
    cursor = listed.value.nextCursor;
    if (cursor === null) break;
  }
  return { ok: true, value: found };
}

async function readTask(client: Client, id: string): Promise<Reading> {
  const listed = await findTasks(
    client,
    {},
    (task) => typeof task === 'object' && task !== null && (task as { id?: unknown }).id === id,
  );
  if (!listed.ok) return { kind: 'error', outcome: listed.outcome };
  const [task] = listed.value;
  if (task === undefined) return { kind: 'missing' };
  return readable(task) ? { kind: 'task', task } : { kind: 'unreadable' };
}

function readingFailure(reading: Exclude<Reading, { kind: 'task' }>, id: string): Outcome {
  if (reading.kind === 'error') return reading.outcome;
  if (reading.kind === 'missing') {
    return failure(
      'notFound',
      `There is no task ${shown(id)} in this room, or you cannot see it.`,
      'Run `koala tasks` to see the task ids.',
    );
  }
  return failure(
    'taskUnreadable',
    `The room sent task ${shown(id)} in a form this koala cannot read.`,
    'Run `koala doctor` to check that your koalacode is up to date.',
  );
}

// -- Shared setup -------------------------------------------------------------------------------

interface Setup {
  git: Git;
  connection: Connection;
  client: Client;
}

function setUp(context: Context): { ok: true; value: Setup } | { ok: false; outcome: Outcome } {
  const git = findGit(context.env);
  if (!git) return { ok: false, outcome: { ok: false, error: localError('gitUnavailable') } };
  const saved = loadConnection(context.cwd, { env: context.env, platform: process.platform });
  if (!saved.ok) return { ok: false, outcome: { ok: false, error: localError(saved.code) } };
  const client = createClient({
    serverUrl: saved.value.serverUrl,
    token: saved.value.token,
    client: 'cli',
    correlationId: randomUUID(),
    timeoutMs: TIMEOUT_MS,
  });
  return { ok: true, value: { git, connection: saved.value, client } };
}

/**
 * The member a lease belongs to, as the room decides who may release it: a pending lease is kept
 * for `reservedFor`, which after a handoff is not the `memberId` that made it.
 */
const ownerOf = (lease: Lease) =>
  lease.state === 'pending' && lease.reservedFor !== null ? lease.reservedFor : lease.memberId;

const myTaskLeases = (leases: readonly Lease[], memberId: string, taskId: string) =>
  leases.filter((lease) => ownerOf(lease) === memberId && lease.taskId === taskId);

/** Releases each lease. Returns those the room did not release. */
async function releaseAll(client: Client, leases: readonly Lease[]): Promise<Lease[]> {
  const kept: Lease[] = [];
  for (const lease of leases) {
    const released = await client.call('DELETE /v1/leases/{id}', { id: lease.id });
    if (!released.ok) kept.push(lease);
  }
  return kept;
}

// -- koala task start ---------------------------------------------------------------------------

/** Startable states. `done`, `dropped` and any state this koala does not know are refused. */
const STARTABLE: readonly string[] = ['open', 'in-progress'];

async function start(context: Context, taskId: string): Promise<Outcome> {
  const { cwd, flags, lists } = context;
  const ready = setUp(context);
  if (!ready.ok) return ready.outcome;
  const { git, connection, client } = ready.value;
  const me = connection.member.id;

  const worktrees = listWorktrees(git, cwd);
  const main = worktrees?.[0];
  if (!worktrees || !main) return { ok: false, error: localError('notARepository') };

  const reading = await readTask(client, taskId);
  if (reading.kind !== 'task') return readingFailure(reading, taskId);
  const { task } = reading;
  const name = shown(task.id);

  if (!(TASK_STATES as readonly string[]).includes(task.state)) {
    return failure(
      'taskStateUnknown',
      `The room gives task ${name} a state this koala does not know, so it was not started.`,
      'Run `koala doctor` to check that your koalacode is up to date.',
    );
  }
  if (!STARTABLE.includes(task.state)) {
    return failure(
      'taskClosed',
      `Task ${name} is ${task.state}, so it was not started.`,
      'Run `koala tasks` to pick an open task.',
    );
  }
  if (task.assigneeId !== null && task.assigneeId !== me) {
    return failure(
      'alreadyClaimed',
      `Task ${name} is assigned to another member, so it was not started.`,
      'Run `koala tasks` to pick another task, or ask them to hand it over.',
    );
  }

  const paths = lists?.['path'] ?? [];
  if (task.globs.length > 0 && paths.length > 0) {
    return {
      ok: false,
      error: usageError(
        `Task ${name} already names its paths in the room, so \`--path\` is not used.`,
        `Run \`koala task start ${printable(task.id)}\` without \`--path\`.`,
      ),
    };
  }
  const globs = task.globs.length > 0 ? task.globs : paths;
  if (globs.length === 0) {
    return {
      ok: false,
      error: usageError(
        `Task ${name} names no paths to claim.`,
        `Run \`koala task start ${printable(task.id)} --path <glob>\`, once for each path.`,
      ),
    };
  }

  const asked = typeof flags['branch'] === 'string' ? flags['branch'] : undefined;
  if (task.branch !== null && asked !== undefined && asked !== task.branch) {
    return {
      ok: false,
      error: usageError(
        `Task ${name} already uses the branch ${shown(task.branch)}.`,
        `Run \`koala task start ${printable(task.id)}\` without \`--branch\`.`,
      ),
    };
  }
  const branch = task.branch ?? asked ?? `koala/${task.id}`;
  if (!validBranch(git, cwd, branch)) {
    return {
      ok: false,
      error: usageError(
        `${shown(branch)} cannot be a git branch name.`,
        'Pass another name with `--branch <name>`.',
      ),
    };
  }

  const wanted = typeof flags['worktree'] === 'string' ? flags['worktree'] : undefined;
  const fallback = defaultWorktreePath(main.path, task.id);
  const placement = placeWorktree(git, cwd, worktrees, branch, wanted, fallback, existsSync);
  if (placement.kind === 'taken') {
    return failure(
      'worktreeTaken',
      `The folder ${shown(placement.path)} already exists and is not the worktree for ${shown(branch)}.`,
      'Pass another folder with `--worktree <path>`, or move that folder away.',
    );
  }
  if (placement.kind === 'elsewhere') {
    return failure(
      'worktreeElsewhere',
      `The branch ${shown(branch)} is already checked out in ${shown(placement.path)}.`,
      `Run \`koala task start ${printable(task.id)}\` without \`--worktree\` to use that folder.`,
    );
  }

  if (placement.kind === 'missing') {
    const path = quote(placement.path);
    return failure(
      'worktreeMissing',
      `Git still lists a worktree at ${shown(placement.path)}, but its folder is gone or is no longer a worktree.`,
      placement.locked
        ? `It is locked, so run \`git worktree unlock ${path}\` and \`git worktree prune\` to forget it, then run \`koala task start ${printable(task.id)}\` again.`
        : `Run \`git worktree prune\` to forget it, then run \`koala task start ${printable(task.id)}\` again.`,
    );
  }

  // The task is taken first. Its assignee is compared and set in one step, so of two starts at once
  // only one takes it, and a task handed to someone else since it was read is left alone. Nothing is
  // ever undone: a step that fails stops the start, and the report says what was done, as undoing
  // could change what someone else did in the meantime.
  const change: { state?: 'in-progress'; branch?: string } = {};
  if (task.state !== 'in-progress') change.state = 'in-progress';
  if (task.branch !== branch) change.branch = branch;
  const changing = task.assigneeId === null || Object.keys(change).length > 0;
  const done: Done = {
    task: task.assigneeId === null ? 'taken' : changing ? 'updated' : 'unchanged',
    claim: 'none',
    worktree: null,
    branchMade: false,
  };
  // A room's message is not always a sentence of its own, so it follows what failed.
  const report = (cause: Cause, failed?: string) =>
    stopped(
      failed === undefined ? cause : { ...cause, message: `${failed}: ${cause.message}` },
      done,
      { task, branch, globs, context },
    );
  if (done.task !== 'unchanged') {
    const body = { ...change, assigneeId: me, expectedAssigneeId: task.assigneeId };
    const taken = await client.call('PATCH /v1/tasks/{id}', { id: task.id, body });
    if (!taken.ok) {
      if (taken.error.code !== 'roomUnreachable') return fromRoom(taken.error);
      // The change may have reached the room even though its answer did not.
      done.task = 'unknown';
      return report(roomError(taken.error), `Taking task ${name} failed`);
    }
  }

  const claimed = await client.call('POST /v1/leases', { body: { globs, taskId: task.id } });
  if (!claimed.ok) {
    if (claimed.error.code === 'roomUnreachable') done.claim = 'unknown';
    return report(roomError(claimed.error), `Claiming ${globs.map(printable).join(', ')} failed`);
  }
  const lease = claimed.value;
  done.claim = lease;

  let created = false;
  if (placement.kind === 'create') {
    // A branch someone made since the placement was decided is theirs, never offered for deleting.
    const existed = branchExists(git, cwd, branch);
    const added = addWorktree(git, cwd, placement, branch);
    if (!added.ok) {
      // Git can stop with an error after it made the worktree, as when a hook fails.
      const there = listWorktrees(git, cwd)?.find(
        (tree) => tree.branch === branch && !tree.prunable,
      );
      done.worktree = there?.path ?? null;
      done.branchMade = !existed && branchExists(git, cwd, branch);
      const said = added.said === '' ? 'nothing' : `"${added.said}"`;
      return report({
        code: 'gitFailed',
        message: `Git could not create a worktree for ${shown(branch)} at ${shown(placement.path)}. Git said: ${said}.`,
        next: '',
        exit: EXIT.refused,
      });
    }
    created = true;
  }

  const pending = lease.state === 'pending';
  const value = {
    taskId: task.id,
    title: task.title,
    branch,
    branchCreated: placement.kind === 'create' && placement.newBranch,
    worktree: placement.path,
    worktreeCreated: created,
    lease,
  };
  const text = [
    `Started task ${printable(task.id)}: ${printable(task.title)}`,
    `Branch: ${printable(branch)}${value.branchCreated ? ' (new)' : ''}`,
    `Worktree: ${printable(placement.path)}${created ? ' (new)' : ' (already there)'}`,
    `Claimed: ${globs.map(printable).join(', ')} until ${printable(lease.expiresAt)}${
      pending ? ', kept for you until a session of yours claims the same paths' : ''
    }`,
    'koala never commits, pushes or merges for you.',
    `Next: cd into the worktree and start your agent there. Run \`koala task finish\` when you stop.`,
  ].join('\n');
  return { ok: true, value, text };
}

// -- Reporting a start that stopped -------------------------------------------------------------

type Cause = Pick<CliError, 'code' | 'message' | 'next' | 'exit'>;

/** What a start had done when it stopped. `unknown` when the room's answer was lost. */
interface Done {
  /** `taken`: this start assigned it. `updated`: it was yours, and its state or branch was set. */
  task: 'taken' | 'updated' | 'unchanged' | 'unknown';
  claim: Lease | 'none' | 'unknown';
  /** Where git made the worktree before it failed, as when a hook fails. */
  worktree: string | null;
  /** The branch exists after git failed, though it did not before. */
  branchMade: boolean;
}

/**
 * Stops a start and says exactly what it had done, and the two ways on: the same start again, which
 * carries on from there, or the commands that give it all back. Nothing is undone for the member.
 */
function stopped(
  cause: Cause,
  done: Done,
  run: { task: Task; branch: string; globs: readonly string[]; context: Context },
): Outcome {
  const { task, branch, globs, context } = run;
  const name = shown(task.id);
  const paths = globs.map(printable).join(', ');
  const facts = [
    done.task === 'taken'
      ? `this start took task ${name} and set it in progress, on the branch ${shown(branch)}`
      : done.task === 'updated'
        ? `task ${name} was already yours, and this start set it in progress, on the branch ${shown(branch)}`
        : done.task === 'unknown'
          ? `this start may have taken task ${name}, as the room's answer was lost`
          : `task ${name} was already yours, and this start did not change it`,
    done.claim === 'none'
      ? 'it made no claim'
      : done.claim === 'unknown'
        ? `it may have claimed ${paths}, as the room's answer was lost`
        : `it claimed ${paths} as ${shown(done.claim.id)}`,
    done.worktree !== null
      ? `git made the worktree ${shown(done.worktree)} on the branch ${shown(branch)}`
      : done.branchMade
        ? `the branch ${shown(branch)} exists, but git made no worktree`
        : 'git made no worktree',
  ];
  const said = cause.message.trimEnd().replace(/[.]?$/, '.');

  const { flags } = context;
  const again = [
    `koala task start ${quote(task.id)}`,
    ...(task.globs.length === 0 ? globs.map((glob) => `--path ${quote(glob)}`) : []),
    ...(typeof flags['branch'] === 'string' ? [`--branch ${quote(flags['branch'])}`] : []),
    ...(typeof flags['worktree'] === 'string' ? [`--worktree ${quote(flags['worktree'])}`] : []),
  ].join(' ');
  // Giving back: the task and its claims through the room, then what git made. A task that was
  // already yours stays yours, and only this start's claim is released.
  const claimBack =
    typeof done.claim === 'object'
      ? [`koala release ${quote(done.claim.id)}`]
      : done.claim === 'unknown'
        ? [`koala task finish ${quote(task.id)} --release-only`]
        : [];
  const back = [
    ...(done.task === 'taken' || done.task === 'unknown'
      ? [`koala task give-back ${quote(task.id)}`]
      : claimBack),
    ...(done.worktree !== null ? [`git worktree remove ${quote(done.worktree)}`] : []),
    ...(done.branchMade ? [`git branch -d ${quote(branch)}`] : []),
  ];
  const command = (text: string) => `\`${printable(text)}\``;
  const next =
    back.length > 0
      ? `Run ${command(again)} again to carry on, or ${back.map(command).join(' then ')} to give it back.`
      : `Run ${command(again)} again to carry on.`;
  return failure(cause.code, `${said} Done so far: ${facts.join('; ')}.`, next, cause.exit);
}

// -- koala task finish --------------------------------------------------------------------------

const SECTIONS = [
  ['done', '[Done]'],
  ['remaining', '[Remaining]'],
  ['questions', '[Open questions]'],
] as const;
type Part = (typeof SECTIONS)[number][0];
type Parts = Record<Part, string>;

/** Lines that start with `#` are notes for the member and are left out, as in a git message. */
export function parseDraft(text: string): Parts | undefined {
  const parts: Partial<Record<Part, string[]>> = {};
  let current: Part | undefined;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('#')) continue;
    const heading = SECTIONS.find(([, title]) => line.trim() === title);
    if (heading) {
      if (parts[heading[0]]) return undefined;
      current = heading[0];
      parts[current] = [];
    } else if (current) parts[current]?.push(line);
    else if (line.trim() !== '') return undefined;
  }
  const read = (part: Part) => parts[part]?.join('\n').trim();
  const [done, remaining, questions] = [read('done'), read('remaining'), read('questions')];
  if (done === undefined || remaining === undefined || questions === undefined) return undefined;
  return { done, remaining, questions };
}

function draftText(header: string[], given: Partial<Parts>): string {
  return [
    ...header.map((line) => `# ${line}`),
    '# Lines that start with # are left out. Write under each heading, then save and close.',
    '# Leave [Done] empty to stop without storing anything.',
    '',
    ...SECTIONS.flatMap(([part, title]) => [title, given[part] ?? '', '']),
  ].join('\n');
}

async function finish(context: Context, named: string | undefined): Promise<Outcome> {
  const { cwd, flags, prompt } = context;
  const ready = setUp(context);
  if (!ready.ok) return ready.outcome;
  const { git, connection, client } = ready.value;
  const me = connection.member.id;
  const here = describeHere(git, cwd);
  if (!here) return { ok: false, error: localError('notARepository') };

  let task: Task;
  if (named !== undefined) {
    const reading = await readTask(client, named);
    if (reading.kind !== 'task') return readingFailure(reading, named);
    task = reading.task;
  } else {
    const ask = 'Run `koala task finish <task>` with the task id.';
    if (here.branch === null) {
      return failure(
        'taskUnknown',
        'This worktree has no branch checked out, so koala cannot tell which task it is for.',
        ask,
      );
    }
    const branch = here.branch;
    const mine = await findTasks(
      client,
      { assigneeId: me },
      (item) => typeof item === 'object' && item !== null && (item as Task).branch === branch,
    );
    if (!mine.ok) return mine.outcome;
    if (mine.value.length !== 1) {
      const which = mine.value.length === 0 ? 'No task of yours' : 'More than one task of yours';
      return failure('taskUnknown', `${which} uses the branch ${shown(branch)}.`, ask);
    }
    const [only] = mine.value;
    if (!readable(only)) return readingFailure({ kind: 'unreadable' }, branch);
    task = only;
  }

  const leases = await client.call('GET /v1/leases');
  if (!leases.ok) return fromRoom(leases.error);
  const releasing = myTaskLeases(leases.value.items, me, task.id);

  let handoff: unknown = null;
  // The handoff names this worktree's branch and commit, so they must be the task's.
  if (!flags['release-only'] && task.branch !== null && here.branch !== task.branch) {
    return failure(
      'wrongWorktree',
      `Task ${shown(task.id)} is on the branch ${shown(task.branch)}, and this worktree is not.`,
      `Run \`koala task finish\` inside the task's worktree, or add \`--release-only\` to only release the claims.`,
    );
  }
  if (!flags['release-only']) {
    const to = await recipient(client, flags, me);
    if (!to.ok) return to.outcome;
    const parts = await writeParts(context, here, task, to.label, releasing);
    if (!parts.ok) return parts.outcome;
    const { done, remaining, questions } = parts.value;
    const summary = [
      `Handoff for task ${printable(task.id)} to ${to.label}:`,
      `Done: ${done}`,
      `Remaining: ${remaining || '(nothing)'}`,
      `Open questions: ${questions || '(none)'}`,
      `It names branch ${printable(here.branch ?? '(none)')}, commit ${here.commit ?? '(none)'} and worktree ${printable(basename(here.top))}.`,
    ].join('\n');
    const agreed = await prompt.confirm(
      'yes',
      `${summary}\nStore this handoff and release ${releasing.length} claim(s)?`,
    );
    if (!agreed.ok) return agreed;
    if (!agreed.value) {
      return {
        ok: true,
        value: { stored: false },
        text: 'Nothing was stored, and your claims are kept.',
      };
    }
    const posted = await client.call('POST /v1/handoffs', {
      body: {
        to: to.value,
        draftedBy: 'member',
        // The member wrote every part, and agreed to this exact text above.
        confirmedByMember: true,
        done,
        remaining,
        openQuestions: questions,
        taskId: task.id,
        ...(here.branch !== null && { branch: here.branch }),
        ...(here.commit !== null && { commit: here.commit }),
        worktree: basename(here.top),
      },
    });
    if (!posted.ok) return fromRoom(posted.error);
    handoff = posted.value;
    rmSync(here.draftFile, { force: true });
  }

  const kept = await releaseAll(client, releasing);
  if (kept.length > 0) {
    const stored = handoff === null ? 'The room' : 'The handoff is stored, but the room';
    return failure(
      'releaseFailed',
      `${stored} could not release ${kept.length} of your claims for task ${shown(task.id)}, so they are still held.`,
      `Run \`koala task finish ${printable(task.id)} --release-only\` when the room can be reached.`,
    );
  }
  const released = releasing.flatMap(({ globs }) => globs);
  const value = {
    taskId: task.id,
    handoff,
    released: releasing.map(({ id }) => id),
    uncommitted: here.uncommitted,
  };
  const text = [
    handoff === null
      ? `Released your claims for task ${printable(task.id)}.`
      : `Stored the handoff for task ${printable(task.id)}.`,
    `Released: ${released.length > 0 ? released.map(printable).join(', ') : 'nothing'}`,
    here.uncommitted > 0
      ? `${here.uncommitted} file(s) still have changes that are not committed. koala never commits, pushes or merges for you.`
      : 'koala never commits, pushes or merges for you.',
  ].join('\n');
  return { ok: true, value, text };
}

async function recipient(
  client: Client,
  flags: Context['flags'],
  me: string,
): Promise<
  | { ok: true; value: { memberId: string; client: 'claude-code' | 'codex' | null }; label: string }
  | { ok: false; outcome: Outcome }
> {
  const toClient = flags['client'];
  if (toClient !== undefined && toClient !== 'claude-code' && toClient !== 'codex') {
    return {
      ok: false,
      outcome: {
        ok: false,
        error: usageError(
          '`--client` must be claude-code or codex.',
          'Run the command again with one of them.',
        ),
      },
    };
  }
  const client_ = toClient ?? null;
  const target = flags['to'];
  if (typeof target !== 'string') {
    return { ok: true, value: { memberId: me, client: client_ }, label: 'yourself' };
  }
  const status = await client.call('GET /v1/status');
  if (!status.ok) return { ok: false, outcome: fromRoom(status.error) };
  const matches = status.value.members.filter(({ id, name }) => id === target || name === target);
  const [member] = matches;
  if (matches.length !== 1 || !member) {
    return {
      ok: false,
      outcome: failure(
        'notFound',
        `There is no single member called ${shown(target)} in this room.`,
        'Run `koala status` and pass a member name or id with `--to`.',
      ),
    };
  }
  return {
    ok: true,
    value: { memberId: member.id, client: client_ },
    label: printable(member.id === me ? 'yourself' : member.name),
  };
}

/**
 * Every part comes from the member: flags, their editor, or answers typed at the terminal. koala
 * prepares notes for them to read, never text that would be stored without them writing it.
 */
async function writeParts(
  context: Context,
  here: NonNullable<ReturnType<typeof describeHere>>,
  task: Task,
  to: string,
  releasing: readonly Lease[],
): Promise<{ ok: true; value: Parts } | { ok: false; outcome: Outcome }> {
  const { env, flags, prompt } = context;
  const given: Partial<Parts> = {};
  for (const [part] of SECTIONS) {
    const value = flags[part];
    if (typeof value === 'string') given[part] = value;
  }
  const empty = (): { ok: false; outcome: Outcome } => ({
    ok: false,
    outcome: failure(
      'handoffEmpty',
      'The handoff says nothing under Done, so nothing was stored and your claims are kept.',
      'Run `koala task finish` again and write what was done.',
      EXIT.usage,
    ),
  });
  const complete = (parts: Partial<Parts>) =>
    parts.done !== undefined && parts.remaining !== undefined && parts.questions !== undefined;

  const editor = env['VISUAL'] || env['EDITOR'];
  if (!complete(given) && prompt.interactive && editor) {
    const header = [
      `Handoff for task ${printable(task.id)}: ${printable(task.title)}`,
      `To: ${to}`,
      `Branch: ${printable(here.branch ?? '(none)')}  Commit: ${here.commit ?? '(none)'}  Worktree: ${printable(basename(here.top))}`,
      `Claims released after: ${
        releasing
          .flatMap(({ globs }) => globs)
          .map(printable)
          .join(', ') || 'none'
      }`,
      `Files with changes that are not committed: ${here.uncommitted}. koala does not commit them.`,
      ...(here.commits.length > 0
        ? ['Commits on this branch:', ...here.commits.map((line) => `  ${printable(line)}`)]
        : []),
    ];
    const fresh = draftText(header, given);
    // A draft kept from an earlier try for this task is offered again, so no writing is lost.
    const earlier = existsSync(here.draftFile) ? readFileSync(here.draftFile, 'utf8') : '';
    const first = fresh.split('\n')[0];
    writeFileSync(here.draftFile, earlier.split('\n')[0] === first ? earlier : fresh, {
      mode: 0o600,
    });
    const edited = spawnSync(`${editor} ${quote(here.draftFile)}`, {
      shell: true,
      stdio: 'inherit',
      env,
    });
    if (edited.status !== 0) {
      return {
        ok: false,
        outcome: failure(
          'editorFailed',
          'Your editor stopped with an error, so nothing was stored.',
          'Fix EDITOR, or pass `--done`, `--remaining` and `--questions`.',
        ),
      };
    }
    const parts = parseDraft(readFileSync(here.draftFile, 'utf8'));
    if (!parts) {
      return {
        ok: false,
        outcome: failure(
          'handoffUnreadable',
          'The handoff draft lost one of its [Done], [Remaining] or [Open questions] headings, or has text outside them.',
          'Run `koala task finish` again and write under the three headings.',
          EXIT.usage,
        ),
      };
    }
    return parts.done === '' ? empty() : { ok: true, value: parts };
  }

  const questions: Record<Part, string> = {
    done: 'What is done?',
    remaining: 'What is left? (Enter for nothing)',
    questions: 'Any open questions? (Enter for none)',
  };
  const parts: Partial<Parts> = { ...given };
  for (const [part] of SECTIONS) {
    if (parts[part] !== undefined) continue;
    const typed = await prompt.answer(part, questions[part], part === 'done' ? undefined : '');
    if (!typed.ok) return { ok: false, outcome: typed };
    parts[part] = typed.value;
  }
  const done = parts.done?.trim() ?? '';
  if (done === '') return empty();
  return {
    ok: true,
    value: {
      done,
      remaining: parts.remaining?.trim() ?? '',
      questions: parts.questions?.trim() ?? '',
    },
  };
}

// -- koala task give-back ------------------------------------------------------------------------

/**
 * Gives a task back: releases the member's claims for it, then, if it is theirs, makes it unassigned
 * and, if it was in progress, open. The assignee is compared as it is changed, so a task someone else
 * took in the meantime is left alone. Git is not touched.
 */
async function giveBack(context: Context, taskId: string): Promise<Outcome> {
  const ready = setUp(context);
  if (!ready.ok) return ready.outcome;
  const { connection, client } = ready.value;
  const me = connection.member.id;
  const reading = await readTask(client, taskId);
  if (reading.kind !== 'task') return readingFailure(reading, taskId);
  const { task } = reading;
  const name = shown(task.id);
  if (![null, me].includes(task.assigneeId)) {
    return failure(
      'alreadyClaimed',
      `Task ${name} is assigned to another member, so it was not given back.`,
      'Run `koala tasks` to see who has it.',
    );
  }

  const leases = await client.call('GET /v1/leases');
  if (!leases.ok) return fromRoom(leases.error);
  const releasing = myTaskLeases(leases.value.items, me, task.id);
  const kept = await releaseAll(client, releasing);
  if (kept.length > 0) {
    return failure(
      'releaseFailed',
      `The room could not release ${kept.length} of your claims for task ${name}, so they are still held and the task is still yours.`,
      `Run \`koala task give-back ${printable(task.id)}\` again when the room can be reached.`,
    );
  }
  if (task.assigneeId === me) {
    const body = {
      assigneeId: null,
      expectedAssigneeId: me,
      ...(task.state === 'in-progress' && { state: 'open' as const }),
    };
    const given = await client.call('PATCH /v1/tasks/{id}', { id: task.id, body });
    if (!given.ok) {
      const error = roomError(given.error);
      return failure(
        error.code,
        `Your claims for task ${name} are released, but the task was not given back. ${error.message}`,
        error.next,
        error.exit,
      );
    }
  }
  const released = releasing.flatMap(({ globs }) => globs);
  const value = { taskId: task.id, released: releasing.map(({ id }) => id) };
  const text = [
    `Gave back task ${printable(task.id)}: it is unassigned${task.state === 'in-progress' ? ' and open' : ''}.`,
    `Released: ${released.length > 0 ? released.map(printable).join(', ') : 'nothing'}`,
    'Git is unchanged. Remove a worktree or branch you no longer need with git.',
  ].join('\n');
  return { ok: true, value, text };
}

// -- The command --------------------------------------------------------------------------------

export const taskCommand: Command = {
  name: 'task',
  summary:
    'Work on a task in its own branch and worktree: koala task start <task>, then koala task finish. koala task give-back <task> hands it back.',
  maxArgs: 2,
  talksToRoom: true,
  // Both subcommands change what others see: claims, the task's assignee and handoffs.
  peopleOnly: true,
  flags: {
    path: {
      type: 'string',
      multiple: true,
      description: 'start: a path to claim when the task names none. Give it once for each path.',
    },
    branch: { type: 'string', description: 'start: the branch name, when the task has none yet.' },
    worktree: { type: 'string', description: 'start: the folder for the worktree.' },
    done: { type: 'string', description: 'finish: what is done.' },
    remaining: { type: 'string', description: 'finish: what is left.' },
    questions: { type: 'string', description: 'finish: open questions.' },
    to: {
      type: 'string',
      description: 'finish: the member the handoff is for. Yourself if left out.',
    },
    client: { type: 'string', description: 'finish: the client it is for, claude-code or codex.' },
    yes: { type: 'boolean', description: 'finish: store the handoff you wrote without asking.' },
    'release-only': {
      type: 'boolean',
      description: 'finish: only release the claims, with no handoff.',
    },
  },
  run: async (context): Promise<Outcome> => {
    const [action, id] = context.args;
    if (action === 'start' && id !== undefined) return start(context, id);
    if (action === 'finish') return finish(context, id);
    if (action === 'give-back' && id !== undefined) return giveBack(context, id);
    const error: CliError = usageError(
      action === 'start'
        ? 'Name the task to start.'
        : action === 'give-back'
          ? 'Name the task to give back.'
          : 'Say whether to start, finish or give back a task.',
      USAGE,
    );
    return { ok: false, error };
  },
};
