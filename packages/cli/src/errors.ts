/**
 * KC-211. KC-295. Errors as the `koala` command shows them: a sentence, a next step and an exit code.
 *
 * Purity: pure.
 * Reads: only its arguments.
 */
import { describeFailure, ERROR_CODES, type Failure, type Message } from '@koalacode/core';
import type { ConfigCode } from './config/index.ts';

/** Control, bidirectional, zero-width, separator and other invisible characters. */
const HIDDEN = /[\\\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/gu;
/** The joiner and the variation selectors, which emoji such as a red heart are made of. */
const EMOJI_PARTS = /[\u200d\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u;

function escapeHidden(text: string, mode: 'strict' | 'approval' | 'free'): string {
  return text.replace(HIDDEN, (character) => {
    if (character === ' ') return character;
    if (character === '\\') return mode === 'approval' ? '\\\\' : character;
    if (mode === 'free' && EMOJI_PARTS.test(character)) return character;
    const hex = (character.codePointAt(0) ?? 0).toString(16);
    return `\\u{${mode === 'approval' ? hex.toUpperCase() : hex}}`;
  });
}

/**
 * Writes every character that could hide or rewrite text as a `\u{…}` escape, and a backslash as
 * two, so the person sees exactly what the room sent: a right-to-left mark or a zero-width space
 * cannot make one path look like another.
 */
export const visible = (text: string) => escapeHidden(text, 'approval');

/**
 * For a path, glob, command, id or name: anything someone claims or approves. Writes every hidden
 * character out, such as `\u{200b}`, as the dashboard does in a path (D-124, 10). They could
 * rewrite a terminal, and without them one path could pass for another.
 */
export const printable = (text: string) => escapeHidden(text, 'strict');

/**
 * For free text such as notes and titles. As `printable`, but emoji keep their joiners and variation
 * selectors, so ❤️ stays as it is. Controls and bidirectional characters are still written out.
 */
export const printableText = (text: string) => escapeHidden(text, 'free');

export const EXIT = {
  ok: 0,
  refused: 1,
  usage: 2,
  unreachable: 3,
  notSetUp: 4,
  internal: 5,
} as const;

export const EXIT_MEANINGS: Readonly<Record<number, string>> = {
  [EXIT.ok]: 'It worked.',
  [EXIT.refused]: 'The room, or koalacode itself, refused.',
  [EXIT.usage]: 'The command was not typed correctly, or an answer was missing.',
  [EXIT.unreachable]: 'The room server cannot be reached.',
  [EXIT.notSetUp]: 'This computer or folder is not set up for the room.',
  [EXIT.internal]: 'koalacode failed. This is a bug.',
};

export interface CliError extends Message {
  code: string;
  params: unknown;
  exit: number;
}

export type LocalCode =
  | Exclude<ConfigCode, 'invalidInput'>
  | 'invalidInput'
  | 'sessionUnusable'
  | 'agentShell'
  | 'internal';

const REJOIN = 'Ask the room owner for a new invite link, then run `koala join <invite-link>`.';
const CONFIG_DIR = 'Set XDG_CONFIG_HOME to a folder of yours that is not in a git repository.';
const signIn = describeFailure({ code: 'tokenInvalid', params: { reason: 'missing' } });

const LOCAL: Record<LocalCode, Message & { exit: number }> = {
  notConnected: { ...signIn, exit: EXIT.notSetUp },
  tokenMissing: {
    message: 'Your sign-in for this room is no longer stored on this computer.',
    next: REJOIN,
    exit: EXIT.notSetUp,
  },
  notARepository: {
    message: 'This folder is not in a git repository.',
    next: "Run `koala` inside your project's folder.",
    exit: EXIT.notSetUp,
  },
  gitUnavailable: {
    message: 'koalacode cannot find git.',
    next: 'Install git, then try again.',
    exit: EXIT.notSetUp,
  },
  configDirUnusable: {
    message: 'koalacode cannot use its config folder.',
    next: 'Check the permissions of ~/.config/koalacode, or of XDG_CONFIG_HOME if you set it.',
    exit: EXIT.notSetUp,
  },
  configInRepository: {
    message:
      'The koalacode config folder is inside a git repository, where a token could be committed.',
    next: CONFIG_DIR,
    exit: EXIT.notSetUp,
  },
  configInvalid: {
    message: "koalacode's saved room details for this folder are damaged or were changed.",
    next: REJOIN,
    exit: EXIT.notSetUp,
  },
  tokenFileExposed: {
    message: 'Other users of this computer could read your room token.',
    next: REJOIN,
    exit: EXIT.notSetUp,
  },
  keychainUnavailable: {
    message: 'Your keychain did not give koalacode its room token.',
    next: 'Unlock your keychain, then try again.',
    exit: EXIT.notSetUp,
  },
  tokenStoreFailed: {
    message: 'koalacode could not change what it has stored for this room.',
    next: 'Unlock your keychain and check the config folder permissions, then try again.',
    exit: EXIT.notSetUp,
  },
  invalidInput: {
    message: 'The room details are not in the expected format.',
    next: 'Check the invite link and try again.',
    exit: EXIT.refused,
  },
  sessionUnusable: {
    message: 'This looks like an agent session, but its session id cannot be used.',
    next: 'Start a new session in this folder, then try again.',
    exit: EXIT.refused,
  },
  agentShell: {
    message:
      'This was run by Codex or by a plugin hook, and koala cannot tell which session it is.',
    next: 'Run the command yourself, in a terminal that Claude Code or Codex did not start.',
    exit: EXIT.refused,
  },
  internal: {
    message: 'koalacode hit an unexpected problem.',
    next: 'Run the command again. If it keeps happening, report it.',
    exit: EXIT.internal,
  },
};

export function localError(code: LocalCode): CliError {
  return { code, params: {}, ...LOCAL[code] };
}

export function usageError(message: string, next = 'Run `koala help` to see the commands.') {
  return { code: 'usage', params: {}, message, next, exit: EXIT.usage } satisfies CliError;
}

function fromCatalogue(code: string, params: unknown): Message | undefined {
  if (!(ERROR_CODES as string[]).includes(code)) return undefined;
  try {
    const text = describeFailure({ code, params } as Failure);
    return `${text.message} ${text.next}`.includes('undefined') ? undefined : text;
  } catch {
    return undefined;
  }
}

/** An error body from the room. Its own words win. The catalogue fills in any that are missing. */
export function roomError(body: {
  code: string;
  params: unknown;
  message: string;
  next: string;
}): CliError {
  const { code, params } = body;
  const fallback = fromCatalogue(code, params) ?? {
    message: 'The room refused this.',
    next: 'Run `koala doctor` to check that your koalacode is up to date.',
  };
  const exit =
    code === 'roomUnreachable'
      ? EXIT.unreachable
      : code === 'tokenInvalid' || code === 'versionMismatch'
        ? EXIT.notSetUp
        : EXIT.refused;
  return {
    code,
    params,
    message: body.message || fallback.message,
    next: body.next || fallback.next,
    exit,
  };
}
