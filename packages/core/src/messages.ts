/**
 * KC-003. The error catalogue: a plain sentence and a next step for every code (brief §7).
 *
 * Purity: pure.
 * Reads: only its arguments. Times are shown in UTC unless the caller passes its own formatter.
 *
 * Names and paths come from other members, and these messages reach agents and terminals. So every
 * value is cleaned, and a value goes into a suggested command only if a shell would leave it alone.
 */
import type { ActionClass } from './approvals.ts';
import type { ErrorCode, ErrorParams, Failure, InputProblem } from './errors.ts';
import type { Timestamp } from './ids.ts';
import type { AgentClient, Role } from './principals.ts';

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

type Catalogue = {
  [C in ErrorCode]: (params: ErrorParams[C], time: (at: Timestamp) => string) => Message;
};

const MAX_VALUE = 80;
const MAX_LISTED = 3;

/** Removes control, bidirectional and zero-width characters and backticks, then caps the length. */
function clean(value: string): string {
  const visible = Array.from(value.replace(/[\p{C}\p{Zl}\p{Zp}`]/gu, ''));
  return visible.length > MAX_VALUE
    ? `${visible.slice(0, MAX_VALUE - 1).join('')}…`
    : visible.join('');
}

function utc(at: Timestamp): string {
  const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(at);
  return parts ? `${parts[2]} UTC on ${parts[1]}` : 'an unknown time';
}

function list(values: readonly string[], none: string): string {
  if (values.length === 0) return none;
  const shown = values.slice(0, MAX_LISTED).map((value) => `\`${clean(value)}\``);
  const more = values.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

/** The first value if it is safe to paste into a shell inside double quotes, or else `fallback`. */
function argument(values: readonly string[], fallback: string): string {
  const first = values[0];
  return first !== undefined && /^[\w./*@][\w./*@-]{0,79}$/.test(first) ? first : fallback;
}

function people(roles: readonly Role[]): string {
  if (roles.length === 0) return 'nobody in this room';
  const names = roles.map((role) => (/^[aeiou]/.test(role) ? `an ${role}` : `a ${role}`));
  const last = names.pop();
  return names.length > 0 ? `${names.join(', ')} or ${last}` : `${last}`;
}

const CLIENT_NAMES: Record<AgentClient, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };

const ACTIONS: Record<ActionClass, string> = {
  destructive: 'This action deletes files or rewrites history',
  'protected-path': 'This action changes protected files',
  'lease-break': "Taking away another member's claim",
  'role-change': "Changing a member's role",
};

const PROBLEMS: Record<InputProblem, (field: string) => Message> = {
  'not-json': () => ({
    message: 'The room server could not read the request.',
    next: 'Run `koala doctor` to check that your koalacode is up to date.',
  }),
  missing: (field) => ({ message: `${field} is missing.`, next: 'Add it and try again.' }),
  'unknown-field': (field) => ({
    message: `The room server does not know ${field}.`,
    next: 'Check the spelling, or run `koala doctor` to compare versions.',
  }),
  'wrong-type': (field) => ({
    message: `${field} has the wrong type of value.`,
    next: 'Correct it and try again.',
  }),
  'bad-format': (field) => ({
    message: `${field} is not in the expected format.`,
    next: 'Correct it and try again.',
  }),
  'not-allowed': (field) => ({
    message: `${field} has a value that is not allowed here.`,
    next: 'Choose one of the allowed values and try again.',
  }),
  'too-long': (field) => ({ message: `${field} is too long.`, next: 'Shorten it and try again.' }),
  'too-many': (field) => ({
    message: `${field} has too many entries.`,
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

const DOCTOR = 'Run `koala doctor` to find the problem.';
const RESTART = 'Start a new session in this folder, then try again.';

const CATALOGUE: Catalogue = {
  roleDenied: (p) => {
    if (p.reason === 'person-only') {
      return {
        message: 'Only a person can do this, not an agent.',
        next: 'Do it yourself with the `koala` command or in the dashboard.',
      };
    }
    if (p.reason === 'own-request') {
      return {
        message: "You can't approve your own request.",
        next: 'Ask another member to look at it.',
      };
    }
    return {
      message: `Your role in this room is ${p.role}, and this needs ${people(p.needs)}.`,
      next: 'Ask the room owner to do it or to change your role.',
    };
  },

  leaseRequired: (p) => ({
    message: `You have not claimed ${list(p.paths, 'these files')}, so you can't edit there yet.`,
    next: `Run \`koala claim "${argument(p.paths, '<path>')}"\`, then try again.`,
  }),

  leaseConflict: (p, time) => {
    const holder = clean(p.holderName);
    const using = p.holderClient === null ? '' : ` (using ${CLIENT_NAMES[p.holderClient]})`;
    const ask = `koala nudge ${argument([p.holderName], '<name>')} "can I have ${argument(p.globs, 'those files')}?"`;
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
    next:
      p.approvers.length === 0
        ? 'Ask the room owner to choose who can approve this.'
        : `Ask your agent to request approval. It can come from ${people(p.approvers)}.`,
  }),

  approvalRequired: (p) => {
    const before = {
      none: 'needs approval first',
      denied: 'needs approval, and the last request was denied',
      expired: 'needs approval, and the last one has expired',
      used: 'needs a new approval, because the last one was already used',
    }[p.previous];
    return {
      message: `${ACTIONS[p.actionClass]} ${p.actionClass === 'destructive' || p.actionClass === 'protected-path' ? 'and ' : ''}${before}.`,
      next:
        p.approvers.length === 0
          ? 'Ask the room owner to choose who can approve this.'
          : p.previous === 'denied'
            ? 'Talk to the person who denied it, or find another way.'
            : `Request approval. It can come from ${people(p.approvers)}.`,
    };
  },

  approvalPending: (p, time) => ({
    message: `This is waiting for approval from ${people(p.approvers)}.`,
    next: `Try again once it is approved. The request expires at ${time(p.expiresAt)}.`,
  }),

  capReached: (p, time) => ({
    message: `You have reached today's limit of ${p.limit} ${p.cap === 'toolCallsPerDay' ? 'tool calls' : 'approval requests'} in this room.`,
    next: `It resets at ${time(p.resetsAt)}. The room owner can raise it.`,
  }),

  principalUnresolved: (p) => ({
    message: {
      'unknown-session': 'The room does not know this session, so it cannot tell who is asking.',
      'session-ended': 'This session has already ended in the room.',
      'unknown-subagent': 'The room cannot tell which session this sub-agent belongs to.',
      cycle: 'The room cannot tell which session this sub-agent belongs to.',
      'too-deep': 'This sub-agent is nested too deeply for the room to tell who it works for.',
    }[p.reason],
    next: RESTART,
  }),

  roomUnreachable: (p) => ({
    message: {
      'no-connection': 'The room server cannot be reached.',
      timeout: 'The room server took too long to answer.',
      'server-error': 'The room server ran into a problem.',
    }[p.reason],
    next:
      p.failMode === 'open'
        ? `You can keep working, and your activity will sync later. ${DOCTOR}`
        : p.failMode === 'open-reads'
          ? `You can still read files, but not change them. ${DOCTOR}`
          : DOCTOR,
  }),

  invalidInput: (p) =>
    PROBLEMS[p.problem](p.field === null ? 'A value' : `\`${clean(p.field) || 'A value'}\``),

  tokenInvalid: (p) => {
    const rejoin = 'Ask the room owner for a new invite link, then run `koala join <invite-link>`.';
    return {
      missing: {
        message: 'You are not signed in to this room.',
        next: 'Run `koala join <invite-link>` with the link from the room owner.',
      },
      unknown: { message: 'The room does not recognise your sign-in.', next: rejoin },
      expired: { message: 'Your sign-in for this room has expired.', next: rejoin },
      revoked: { message: 'Your sign-in for this room was cancelled.', next: rejoin },
      'invite-invalid': {
        message: 'This invite link has expired or was already used.',
        next: rejoin,
      },
      'setup-invalid': {
        message: 'The setup code is wrong or was already used.',
        next: 'Run `koala init` again on the machine that runs the server.',
      },
    }[p.reason];
  },

  rateLimited: (p) => ({
    message: 'You are sending requests to the room too quickly.',
    next: `Wait ${p.retryAfterSeconds} ${p.retryAfterSeconds === 1 ? 'second' : 'seconds'}, then try again.`,
  }),

  versionMismatch: (p) =>
    p.upgrade === 'client'
      ? {
          message: 'Your koalacode is too old for this room.',
          next: 'Update koalacode, then run `koala doctor` to check it.',
        }
      : {
          message: 'The room server is too old for your koalacode.',
          next: 'Ask the person who runs the server to update it.',
        },

  notFound: (p) =>
    p.what === 'endpoint'
      ? { message: 'The room server does not offer this.', next: DOCTOR }
      : {
          message: 'That item does not exist, or you cannot see it.',
          next: 'Run `koala status` to see what is in the room.',
        },

  alreadyClaimed: (p) => ({
    message: `${clean(p.assigneeName)} already has this task.`,
    next: 'Run `koala tasks` to pick another one, or ask them to hand it over.',
  }),

  alreadyDecided: (p) =>
    p.what === 'approval'
      ? {
          message: 'This approval request is already closed.',
          next: 'Request approval again if you still need it.',
        }
      : {
          message: 'This handoff was already accepted.',
          next: 'Run `koala status` to see who has the work now.',
        },
};

/** The sentence and next step for a failure. */
export function describeFailure(failure: Failure, options: MessageOptions = {}): Message {
  // `code` and `params` always match, but TypeScript cannot follow that through the lookup.
  const write = CATALOGUE[failure.code] as (
    params: Failure['params'],
    time: (at: Timestamp) => string,
  ) => Message;
  return write(failure.params, options.formatTime ?? utc);
}
