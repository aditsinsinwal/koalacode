/**
 * KC-243. `koala watch`: desktop notifications for approvals and handoffs addressed to you.
 *
 * Purity: I/O. Reads the room through its client, waits between reads, and runs the system's
 * notification tool (`osascript` on macOS, `notify-send` on Linux) without a shell.
 * Reads: the saved connection, the room's status and open handoffs, and the environment it is given.
 *
 * It only tells a person. It sends no request that changes the room, and it never starts a model
 * turn (brief §2.3). People only: an agent session is refused, because this is a loop that never
 * ends on its own.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Approval, ApprovalSubject, Handoff } from '@koalacode/core';
import type { Command, Context, Outcome } from './cli.ts';
import { type Client, type ClientError, createClient } from './client/index.ts';
import { loadConnection } from './config/index.ts';
import { localError, roomError, usageError } from './errors.ts';

export interface Notice {
  kind: 'approval' | 'handoff';
  id: string;
  title: string;
  body: string;
}

/** Shows a notice. `false` when it could not, so the notice is printed instead. */
export type Notifier = (notice: Notice) => Promise<boolean>;

export interface WatchOptions {
  /** How notices reach the desktop. The default runs the system's tool. */
  notifier?: Notifier;
  /** Waits, and ends early when `signal` is aborted. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Ends the watch. The default is Ctrl-C (SIGINT). */
  stop?: () => { signal: AbortSignal; dispose: () => void };
  /** For tests: stop after this many reads of the room. */
  maxPolls?: number | undefined;
}

export const INTERVAL = { defaultSeconds: 30, minSeconds: 5, maxSeconds: 3600 } as const;
/** The longest wait after the room fails to answer, or asks us to slow down. */
const MAX_WAIT_MS = 3600 * 1000;
/** Notices shown one by one in one read. The rest are counted in one more notice. */
export const MAX_NOTICES = 5;
const TITLE_CHARS = 64;
const BODY_CHARS = 240;
/** Ids already shown. Old ones are dropped past this many. */
const SEEN_LIMIT = 10_000;

/**
 * Room text as one short line: whitespace becomes one space, and control, format, bidirectional
 * and zero-width characters go, so the text cannot rewrite a terminal or hide what it says.
 */
export function clean(text: string, max: number): string {
  const line = text
    .replace(/[\s\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\p{C}/gu, '')
    .trim();
  const characters = [...line];
  return characters.length > max ? `${characters.slice(0, max - 1).join('')}…` : line;
}

/** Text for `notify-send`, whose body is read as markup by many notification servers. */
const markup = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * The text is passed as arguments to an `on run argv` script, never written into the script, and
 * no shell runs. Both arguments start with our own words, so neither can be taken for an option.
 */
const OSASCRIPT = [
  '-e',
  'on run argv',
  '-e',
  'display notification (item 2 of argv) with title (item 1 of argv)',
  '-e',
  'end run',
];

/** The system's notifier, or `null` where there is none to try. */
export function systemNotifier(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  timeoutMs = 5000,
): Notifier | null {
  const command =
    platform === 'darwin'
      ? (n: Notice) => ['osascript', [...OSASCRIPT, n.title, n.body]] as const
      : platform === 'linux'
        ? (n: Notice) =>
            ['notify-send', ['--app-name=koalacode', '--', n.title, markup(n.body)]] as const
        : null;
  if (command === null) return null;
  let missing = false;
  return (notice) => {
    if (missing) return Promise.resolve(false);
    const [tool, args] = command(notice);
    return new Promise((resolve) => {
      execFile(tool, args, { env, timeout: timeoutMs, windowsHide: true }, (error) => {
        if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') missing = true;
        resolve(error === null);
      });
    });
  };
}

async function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal });
  } catch {
    // Aborted: the watch is ending.
  }
}

function onInterrupt() {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  return { signal: controller.signal, dispose: () => process.off('SIGINT', stop) };
}

const personOf = (principal: string) =>
  principal.startsWith('human:') ? principal.slice(6) : principal;

function paths(list: string[] | null | undefined): string {
  if (!list || list.length === 0) return '';
  return list.length === 1 ? ` ${list[0]}` : ` ${list[0]} and ${list.length - 1} more`;
}

function asked(subject: ApprovalSubject, name: (id: string) => string): string {
  // A newer room may send a class this client does not know (api-v1, Versions): the default.
  switch (subject.actionClass) {
    case 'destructive':
      return `run ${subject.operation}${paths(subject.paths)}`;
    case 'protected-path':
      return `change protected${paths(subject.paths)}`;
    case 'lease-break':
      return `break lease ${subject.leaseId}`;
    case 'role-change':
      return `make ${name(subject.memberId)} ${subject.role}`;
    default:
      return 'do something that needs approval';
  }
}

/** A notice from the room's own data. All of it is cleaned and cut short. */
export function approvalNotice(approval: Approval, name: (id: string) => string): Notice {
  const id = clean(approval.id, 64);
  const who = clean(name(personOf(approval.onBehalfOf)), 32);
  const what = clean(asked(approval.subject, name), 120);
  return {
    kind: 'approval',
    id: approval.id,
    title: clean('koalacode: approval waiting', TITLE_CHARS),
    body: clean(`${who} asks to ${what}. Run koala approve ${id} or koala deny ${id}.`, BODY_CHARS),
  };
}

export function handoffNotice(handoff: Handoff, name: (id: string) => string): Notice {
  const id = clean(handoff.id, 64);
  const who = clean(name(personOf(handoff.onBehalfOf)), 32);
  const remaining = clean(handoff.remaining, 120);
  return {
    kind: 'handoff',
    id: handoff.id,
    title: clean('koalacode: handoff for you', TITLE_CHARS),
    body: clean(`From ${who}: ${remaining} Run koala handoff accept ${id}.`, BODY_CHARS),
  };
}

/** What a read of the room found. */
type Poll = { ok: true; notices: Notice[] } | { ok: false; error: ClientError };

async function poll(client: Client, seen: Set<string>): Promise<Poll> {
  const status = await client.call('GET /v1/status');
  if (!status.ok) return status;
  const { me, members, approvals, openHandoffs } = status.value;
  const names = new Map(members.map(({ id, name }) => [id, name]));
  const name = (id: string) => names.get(id) ?? 'someone';
  const mine = `human:${me.id}`;
  // A member decides their own request only when they are the room's one active member.
  const alone = members.length === 1 && members[0]?.id === me.id && me.role !== 'viewer';
  const found: Notice[] = approvals
    .filter((a) => a.onBehalfOf !== mine || alone)
    .map((a) => approvalNotice(a, name));

  if (openHandoffs > 0) {
    const handoffs = await client.call('GET /v1/handoffs', {
      query: { state: 'open', to: 'me' },
    });
    if (!handoffs.ok) return handoffs;
    for (const handoff of handoffs.value.items) {
      if (handoff.to.memberId === me.id) found.push(handoffNotice(handoff, name));
    }
  }

  const notices: Notice[] = [];
  for (const notice of found) {
    const key = `${notice.kind}:${notice.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value ?? '');
    notices.push(notice);
  }
  return { ok: true, notices };
}

/** How long the room asked us to wait, or `undefined` when it did not say. */
function retryAfterMs(error: ClientError): number | undefined {
  const seconds = (error.params as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.min(Math.ceil(seconds) * 1000, MAX_WAIT_MS);
}

function intervalMs(flag: string | boolean | undefined): number | undefined {
  if (flag === undefined) return INTERVAL.defaultSeconds * 1000;
  if (typeof flag !== 'string' || !/^[1-9][0-9]{0,4}$/.test(flag)) return undefined;
  const seconds = Number(flag);
  if (seconds < INTERVAL.minSeconds || seconds > INTERVAL.maxSeconds) return undefined;
  return seconds * 1000;
}

export function watchCommand(options: WatchOptions = {}): Command {
  return {
    name: 'watch',
    summary:
      'Show a desktop notification for each approval and handoff addressed to you, until Ctrl-C.',
    flags: {
      interval: {
        type: 'string',
        description: `Seconds between reads of the room, ${INTERVAL.minSeconds} to ${INTERVAL.maxSeconds}. The default is ${INTERVAL.defaultSeconds}.`,
      },
      print: { type: 'boolean', description: 'Print notifications here instead.' },
    },
    talksToRoom: true,
    peopleOnly: true,
    run: (context) => watch(context, options),
  };
}

async function watch(context: Context, options: WatchOptions): Promise<Outcome> {
  const { flags, env } = context;
  const interval = intervalMs(flags['interval']);
  if (interval === undefined) {
    return {
      ok: false,
      error: usageError(
        `\`--interval\` takes a whole number of seconds from ${INTERVAL.minSeconds} to ${INTERVAL.maxSeconds}.`,
      ),
    };
  }
  const saved = loadConnection(context.cwd, { env, platform: process.platform });
  if (!saved.ok) return { ok: false, error: localError(saved.code) };
  const client = createClient({
    serverUrl: saved.value.serverUrl,
    token: saved.value.token,
    client: 'cli',
    correlationId: randomUUID(),
    timeoutMs: 10000,
  });

  const json = flags['json'] === true;
  const out = context.stdout ?? (() => {});
  const err = context.stderr ?? (() => {});
  const notifier = flags['print']
    ? null
    : (options.notifier ?? systemNotifier(process.platform, env));
  const sleep = options.sleep ?? defaultSleep;
  const print = (notice: Notice) =>
    out(json ? `${JSON.stringify(notice)}\n` : `${notice.title}: ${notice.body}\n`);
  const show = async (notice: Notice) => {
    if (!notifier || !(await notifier(notice))) print(notice);
  };

  const stopper = (options.stop ?? onInterrupt)();
  const { signal } = stopper;
  const seen = new Set<string>();
  let notified = 0;
  let polls = 0;
  let failures = 0;
  if (!json) err('Watching for approvals and handoffs addressed to you. Press Ctrl-C to stop.\n');
  try {
    while (!signal.aborted) {
      const result = await poll(client, seen);
      let wait = interval;
      if (result.ok) {
        failures = 0;
        const shown = result.notices.slice(0, MAX_NOTICES);
        for (const notice of shown) await show(notice);
        const more = result.notices.length - shown.length;
        if (more > 0) {
          await show({
            kind: 'approval',
            id: '',
            title: 'koalacode: more waiting',
            body: `${more} more approvals or handoffs are waiting for you. Run koala status.`,
          });
        }
        notified += result.notices.length;
      } else if (result.error.code === 'rateLimited') {
        wait = Math.max(interval, retryAfterMs(result.error) ?? interval * 2);
      } else if (result.error.code === 'roomUnreachable') {
        if (failures === 0) err('The room cannot be reached. koala watch keeps trying.\n');
        failures++;
        wait = Math.min(interval * 2 ** Math.min(failures, 10), MAX_WAIT_MS);
      } else {
        return { ok: false, error: roomError(result.error) };
      }
      polls++;
      if (options.maxPolls !== undefined && polls >= options.maxPolls) break;
      if (signal.aborted) break;
      await sleep(wait, signal);
    }
  } finally {
    stopper.dispose();
  }
  return { ok: true, value: { notified }, text: 'Stopped watching.' };
}

export const watchCommands: Command[] = [watchCommand()];
