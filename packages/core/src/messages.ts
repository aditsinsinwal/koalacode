/**
 * KC-003. The error catalogue: a plain sentence and a next step for every code (brief §7).
 *
 * Purity: pure.
 * Reads: only its arguments. Times are shown in UTC unless the caller passes its own formatter.
 *
 * Names and paths come from other members, and these messages reach agents and terminals. So every
 * value is cleaned, and a value goes into a suggested command only if a shell would leave it alone.
 *
 * A failure may also come from an older or newer server. So nothing about its parameters is assumed,
 * and one we do not know gets a sentence that is still true.
 */
import type { ActionClass } from './approvals.ts';
import type { ErrorCode, ErrorParams, Failure, InputProblem } from './errors.ts';
import type { Timestamp } from './ids.ts';
import { type AgentClient, ROLES, type Role } from './principals.ts';
import type { FailMode } from './settings.ts';

export interface Message {
  /** What happened, in one sentence. */
  message: string;
  /** What the person can do now, in one line. */
  next: string;
}

export interface MessageOptions {
  /** Shows a time to the reader, for example in their own time zone. */
  formatTime?: (time: Timestamp) => string;
}

/** The parameters by name, with no promise about their values. */
type Unsure<T> = { readonly [K in T extends unknown ? keyof T : never]?: unknown };

type Catalogue = {
  [C in ErrorCode]: (params: Unsure<ErrorParams[C]>, time: (at: unknown) => string) => Message;
};

const MAX_VALUE = 80;
const MAX_LISTED = 3;

/** Removes control, bidirectional and zero-width characters and backticks, then caps the length. */
function clean(value: unknown): string {
  if (typeof value !== 'string') return '';
  const visible = Array.from(value.replace(/[\p{C}\p{Zl}\p{Zp}`]/gu, ''));
  return visible.length > MAX_VALUE
    ? `${visible.slice(0, MAX_VALUE - 1).join('')}…`
    : visible.join('');
}

/** The entry for a value from the network, or `undefined` when there is none. */
function pick<T>(table: Readonly<Record<string, T>>, key: unknown): T | undefined {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined;
}

const TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/;

function isTime(at: unknown): at is Timestamp {
  return typeof at === 'string' && TIME.test(at) && !Number.isNaN(Date.parse(at));
}

function utc(at: Timestamp): string {
  const [, date, time] = TIME.exec(at) ?? [];
  return `${time} UTC on ${date}`;
}

function list(values: unknown, none: string): string {
  const names = Array.isArray(values) ? values.map(clean).filter((name) => name !== '') : [];
  if (names.length === 0) return none;
  const shown = names.slice(0, MAX_LISTED).map((name) => `\`${name}\``);
  const more = names.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

/** The value if it is safe to paste into a shell inside double quotes, or else `fallback`. */
function argument(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^[\w./*@][\w./*@-]{0,79}$/.test(value) ? value : fallback;
}

function first(values: unknown): unknown {
  return Array.isArray(values) ? values[0] : undefined;
}

function isEmpty(values: unknown): boolean {
  return Array.isArray(values) && values.length === 0;
}

function isRole(value: unknown): value is Role {
  return ROLES.some((role) => role === value);
}

function people(roles: unknown): string {
  if (!Array.isArray(roles)) return 'a member with the right role';
  if (roles.length === 0) return 'nobody in this room';
  const known = roles.filter(isRole);
  const names = known.map((role) => (/^[aeiou]/.test(role) ? `an ${role}` : `a ${role}`));
  if (known.length < roles.length) names.push('a member with another role');
  const last = names.pop();
  return names.length > 0 ? `${names.join(', ')} or ${last}` : `${last}`;
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

/** What people call each agent. */
export const CLIENT_NAMES: Record<AgentClient, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
};

const DOCTOR = 'Run `koala doctor` to find the problem.';
const COMPARE = 'Run `koala doctor` to compare versions.';
const STATUS = 'Run `koala status` to see what is in the room.';
const RESTART = 'Start a new session in this folder, then try again.';
const REJOIN = 'Ask the room owner for a new invite link, then run `koala join <invite-link>`.';
const NO_APPROVERS = 'Ask the room owner to choose who can approve this.';

const PATH_HINT =
  'Write it from the top of the repository, with `/` between the parts and no `.` or `..`.';
const NAME_HINT = 'Use lower-case letters, digits and `-`.';
const COPY_HINT = 'Copy it again, all of it.';

/** What a value has to look like, by the field names in `validate.ts`. */
const FORMAT_HINTS: Readonly<Record<string, string>> = {
  globs: PATH_HINT,
  paths: PATH_HINT,
  protectedPaths: PATH_HINT,
  name: NAME_HINT,
  ownerName: NAME_HINT,
  commit: "Use the commit's hash, 7 to 64 characters of 0-9 and a-f.",
  branch: 'Give the branch name on one line.',
  worktree: "Give the folder's name, not its path.",
  setupCode: COPY_HINT,
  inviteCode: COPY_HINT,
  cursor: COPY_HINT,
  since: COPY_HINT,
};

/** The hint for the last name in a path such as `changes.globs[3]`. */
function formatHint(path: unknown): string {
  const last = typeof path === 'string' ? path.slice(path.lastIndexOf('.') + 1) : '';
  const name = last.replace(/\[\d+\]$/, '');
  if (name.endsWith('At')) return 'Use a UTC time such as 2027-03-04T10:00:00.000Z.';
  return pick(FORMAT_HINTS, name) ?? 'Correct it and try again.';
}

/** `field` is ready to be shown, and `path` is what the failure held. */
const PROBLEMS: Record<InputProblem, (field: string | null, path: unknown) => Message> = {
  'not-json': () => ({
    message: 'The room server could not read the request.',
    next: 'Run `koala doctor` to check that your koalacode is up to date.',
  }),
  missing: (field) => ({
    message: `${field ?? 'A value'} is missing.`,
    next: 'Add it and try again.',
  }),
  'unknown-field': (field) => ({
    message:
      field === null
        ? 'The request has a field the room server does not know.'
        : `The room server does not know ${field}.`,
    next: 'Check the spelling, or run `koala doctor` to compare versions.',
  }),
  'wrong-type': (field) => ({
    message:
      field === null
        ? 'One of the values has the wrong type.'
        : `${field} has the wrong type of value.`,
    next: 'Correct it and try again.',
  }),
  'bad-format': (field, path) => ({
    message: `${field ?? 'A value'} is not in the expected format.`,
    next: formatHint(path),
  }),
  'not-allowed': (field) => ({
    message:
      field === null
        ? 'A value is not allowed here.'
        : `${field} has a value that is not allowed here.`,
    next: 'Choose one of the allowed values and try again.',
  }),
  'too-long': (field) => ({
    message: `${field ?? 'A value'} is too long.`,
    next: 'Shorten it and try again.',
  }),
  'too-many': (field) => ({
    message: `${field ?? 'A value'} has too many entries.`,
    next: 'Send fewer at a time.',
  }),
  'too-large': () => ({
    message: 'The request is too large.',
    next: 'Send less at a time.',
  }),
  'name-taken': () => ({
    message: 'Another member already has that name.',
    next: 'Choose a different name.',
  }),
  'last-owner': () => ({
    message: 'A room needs at least one owner, and this is the only one.',
    next: 'Make another member an owner first.',
  }),
  'room-exists': () => ({
    message: 'This server already has a room.',
    next: 'Ask its owner for an invite link, then run `koala join <invite-link>`.',
  }),
};

const ACTIONS: Record<ActionClass, string> = {
  destructive: 'This action deletes files or rewrites history and',
  'protected-path': 'This action changes protected files and',
  'lease-break': "Taking away another member's claim",
  'role-change': "Changing a member's role",
};

const PREVIOUS: Record<ErrorParams['approvalRequired']['previous'], string> = {
  none: 'needs approval first',
  denied: 'needs approval, and the last request was denied',
  expired: 'needs approval, and the last one has expired',
  used: 'needs a new approval, because the last one was already used',
};

const CAPS: Record<ErrorParams['capReached']['cap'], string> = {
  toolCallsPerDay: 'tool calls',
  approvalsPerDay: 'approval requests',
};

const UNRESOLVED: Record<ErrorParams['principalUnresolved']['reason'], string> = {
  'unknown-session': 'The room does not know this session, so it cannot tell who is asking.',
  'session-ended': 'This session has already ended in the room.',
  'unknown-subagent': 'The room cannot tell which session this sub-agent belongs to.',
  cycle: 'The room cannot tell which session this sub-agent belongs to.',
  'too-deep': 'This sub-agent is nested too deeply for the room to tell who it works for.',
};

const UNREACHABLE: Record<ErrorParams['roomUnreachable']['reason'], string> = {
  'no-connection': 'The room server cannot be reached.',
  timeout: 'The room server took too long to answer.',
  'server-error': 'The room server ran into a problem.',
};

const WITHOUT_ROOM: Record<FailMode, string> = {
  closed: 'Nothing can run until the room is back.',
  'open-reads': 'You can still read files, but not change them.',
  open: 'You can keep working, and your activity will sync later.',
};

const SIGN_IN: Record<ErrorParams['tokenInvalid']['reason'], Message> = {
  missing: {
    message: 'You are not signed in to this room.',
    next: 'Run `koala join <invite-link>` with the link from the room owner.',
  },
  unknown: { message: 'The room does not recognise your sign-in.', next: REJOIN },
  expired: { message: 'Your sign-in for this room has expired.', next: REJOIN },
  revoked: { message: 'Your sign-in for this room was cancelled.', next: REJOIN },
  'invite-invalid': {
    message: 'This invite link has expired or was already used.',
    next: REJOIN,
  },
  'setup-invalid': {
    message: 'The setup code is wrong or was already used.',
    next: 'Run `koala init` again on the machine that runs the server.',
  },
};

const OUTDATED: Record<ErrorParams['versionMismatch']['upgrade'], Message> = {
  client: {
    message: 'Your koalacode is too old for this room.',
    next: 'Update koalacode, then run `koala doctor` to check it.',
  },
  server: {
    message: 'The room server is too old for your koalacode.',
    next: 'Ask the person who runs the server to update it.',
  },
};

const NOT_FOUND: Record<ErrorParams['notFound']['what'], Message> = {
  endpoint: { message: 'The room server does not offer this.', next: DOCTOR },
  item: { message: 'That item does not exist, or you cannot see it.', next: STATUS },
};

const DECIDED: Record<ErrorParams['alreadyDecided']['what'], Message> = {
  approval: {
    message: 'This approval request is already closed.',
    next: 'Request approval again if you still need it.',
  },
  handoff: {
    message: 'This handoff was already accepted.',
    next: 'Run `koala status` to see who has the work now.',
  },
};

const DENIED: Record<
  ErrorParams['roleDenied']['reason'],
  (p: Unsure<ErrorParams['roleDenied']>) => Message
> = {
  role: (p) => ({
    message: `Your role in this room is ${isRole(p.role) ? p.role : 'not enough'}, and this needs ${people(p.needs)}.`,
    next: 'Ask the room owner to do it or to change your role.',
  }),
  'person-only': () => ({
    message: 'Only a person can do this, not an agent.',
    next: 'Do it yourself with the `koala` command or in the dashboard.',
  }),
  'own-request': () => ({
    message: "You can't approve or deny your own request.",
    next: 'Ask another member who can approve it.',
  }),
};

const CATALOGUE: Catalogue = {
  roleDenied: (p) =>
    pick(DENIED, p.reason)?.(p) ?? {
      message: 'The room does not let you do this.',
      next: 'Ask the room owner about it.',
    },

  leaseRequired: (p) => ({
    message: `You have not claimed ${list(p.paths, 'these files')}, so you can't edit there yet.`,
    next: `Run \`koala claim "${argument(first(p.paths), '<path>')}"\`, then try again.`,
  }),

  leaseConflict: (p, time) => {
    const holder = clean(p.holderName) || 'Another member';
    const client = pick(CLIENT_NAMES, p.holderClient);
    const using = client === undefined ? '' : ` (using ${client})`;
    const ask = `koala nudge ${argument(p.holderName, '<name>')} "can I have ${argument(first(p.globs), 'those files')}?"`;
    return {
      message: `${holder}${using} holds ${list(p.globs, 'these files')} until ${time(p.expiresAt)}.`,
      next: `Run \`${ask}\` or pick another task.`,
    };
  },

  staleFence: () => ({
    message: 'Your claim on these files has ended, and someone else may have changed them since.',
    next: 'Look at the latest version of the files, then claim them again with `koala claim`.',
  }),

  protectedPath: (p) => ({
    message: `${list(p.paths, 'This path')} is protected in this room.`,
    next: isEmpty(p.approvers)
      ? NO_APPROVERS
      : `Ask your agent to request approval. It can come from ${people(p.approvers)}.`,
  }),

  approvalRequired: (p) => {
    const action = pick(ACTIONS, p.actionClass) ?? 'This action';
    const message = `${action} ${pick(PREVIOUS, p.previous) ?? 'needs approval'}.`;
    if (isEmpty(p.approvers)) return { message, next: NO_APPROVERS };
    if (p.previous === 'denied') {
      return { message, next: 'Talk to the person who denied it, or find another way.' };
    }
    return { message, next: `Request approval. It can come from ${people(p.approvers)}.` };
  },

  approvalPending: (p, time) => ({
    message: `This is waiting for approval from ${people(p.approvers)}.`,
    next: `Run \`koala status\` to see when it is decided. It expires at ${time(p.expiresAt)}.`,
  }),

  capReached: (p, time) => {
    const counted = pick(CAPS, p.cap);
    const limit = isCount(p.limit) ? `limit of ${p.limit}` : 'limit on';
    return {
      message:
        counted === undefined
          ? "You have reached one of today's limits in this room."
          : `You have reached today's ${limit} ${counted} in this room.`,
      next: `It resets at ${time(p.resetsAt)}. The room owner can raise it.`,
    };
  },

  principalUnresolved: (p) => ({
    message: pick(UNRESOLVED, p.reason) ?? 'The room cannot tell who is asking.',
    next: RESTART,
  }),

  roomUnreachable: (p) => {
    const meanwhile = pick(WITHOUT_ROOM, p.failMode);
    return {
      message: pick(UNREACHABLE, p.reason) ?? 'The room server did not answer as expected.',
      next: meanwhile === undefined ? DOCTOR : `${meanwhile} ${DOCTOR}`,
    };
  },

  invalidInput: (p) => {
    const name = clean(p.field);
    const field = name === '' ? null : `\`${name}\``;
    return (
      pick(PROBLEMS, p.problem)?.(field, p.field) ?? {
        message: `The room server did not accept ${field ?? 'the request'}.`,
        next: COMPARE,
      }
    );
  },

  tokenInvalid: (p) =>
    pick(SIGN_IN, p.reason) ?? {
      message: 'The room did not accept your sign-in.',
      next: DOCTOR,
    },

  rateLimited: ({ retryAfterSeconds: seconds }) => ({
    message: 'You are sending requests to the room too quickly.',
    next: isCount(seconds)
      ? `Wait ${seconds} ${seconds === 1 ? 'second' : 'seconds'}, then try again.`
      : 'Wait a little, then try again.',
  }),

  versionMismatch: (p) =>
    pick(OUTDATED, p.upgrade) ?? {
      message: 'Your koalacode and the room server do not work together.',
      next: COMPARE,
    },

  notFound: (p) =>
    pick(NOT_FOUND, p.what) ?? {
      message: 'The room server could not find this.',
      next: STATUS,
    },

  alreadyClaimed: (p) => ({
    message: `${clean(p.assigneeName) || 'Another member'} already has this task.`,
    next: 'Run `koala tasks` to pick another one, or ask them to hand it over.',
  }),

  alreadyDecided: (p) =>
    pick(DECIDED, p.what) ?? { message: 'This was already decided.', next: STATUS },
};

const UNKNOWN: Message = {
  message: 'The room server refused this for a reason your koalacode does not know.',
  next: COMPARE,
};

/** Shows a time with the caller's formatter, or in UTC when that is missing or does not work. */
function timeWriter(options: MessageOptions | null | undefined): (at: unknown) => string {
  return (at) => {
    if (!isTime(at)) return 'an unknown time';
    try {
      const format: unknown = options?.formatTime;
      const shown: unknown = typeof format === 'function' ? format(at) : undefined;
      if (typeof shown === 'string') return shown;
    } catch {
      // The caller's formatter threw.
    }
    return utc(at);
  };
}

/** The sentence and next step for a failure, whatever it holds. Never throws. */
export function describeFailure(failure: Failure, options: MessageOptions = {}): Message {
  // Which parameters belong to which code no longer matters: each entry checks what it uses.
  type Entry = (params: object, time: (at: unknown) => string) => Message;
  try {
    const { code, params }: { code: unknown; params: unknown } = failure;
    const write = pick<Entry>(CATALOGUE, code);
    if (write === undefined) return UNKNOWN;
    return write(typeof params === 'object' && params !== null ? params : {}, timeWriter(options));
  } catch {
    // It is null or undefined, or a getter or proxy in it threw.
    return UNKNOWN;
  }
}
