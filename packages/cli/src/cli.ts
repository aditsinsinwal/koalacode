/**
 * KC-211. KC-240. KC-242. KC-265. KC-267. KC-291. The `koala` command framework: commands, flags, output
 * and exit codes.
 *
 * Purity: I/O through the `Io` it is given.
 * Reads: the arguments, the environment it is given, and this package's manifest.
 *
 * Only freshly issued invite links from init and revoke may include an invite code, and only the
 * link of `koala dashboard` its sign-in code.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { connectCommand } from './connect.ts';
import { dashboardCommand } from './dashboard.ts';
import { decideCommands } from './decide.ts';
import { doctorCommand } from './doctor.ts';
import {
  type CliError,
  EXIT,
  EXIT_MEANINGS,
  localError,
  printable,
  roomError,
  usageError,
} from './errors.ts';
import { everydayCommands } from './everyday.ts';
import { exportCommand } from './export.ts';
import { forgetCommand } from './forget.ts';
import { initCommand } from './init.ts';
import { joinCommand, uninstallCommand } from './join.ts';
import { memoryCommands } from './memory.ts';
import { type Ask, createPrompt, type Prompt } from './prompt.ts';
import { revokeCommand } from './revoke.ts';
import { detectSession, type Session } from './session.ts';
import { settingsCommand } from './settings.ts';
import { statuslineCommand } from './statusline.ts';
import { taskCommand } from './task.ts';
import { transferCommands } from './transfer.ts';
import { watchCommands } from './watch.ts';

export interface Io {
  env: NodeJS.ProcessEnv;
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** `null` when there is no terminal to ask at. */
  ask: Ask | null;
  /** The terminal's width, when the output reaches one. */
  columns?: number | undefined;
  /** How long a command waits for the room, when not its own default. Tests set it (issue #68). */
  timeoutMs?: number | undefined;
  /** What was piped in, read only by a command that asks for it (`koala statusline`). */
  input?: (() => Promise<string>) | undefined;
}

export interface Flag {
  type: 'string' | 'boolean';
  description: string;
  /** A string flag that may be given more than once. Every value is in `Context.lists`. */
  multiple?: boolean;
}

export interface Context {
  env: NodeJS.ProcessEnv;
  cwd: string;
  flags: Record<string, string | boolean>;
  /** Every value of each flag marked `multiple`, in order. */
  lists?: Record<string, string[]>;
  args: string[];
  prompt: Prompt;
  /**
   * The terminal, `--json` or not, or `null` when there is none. Only `koala approve` and
   * `koala deny` use it: they ask a person even for `--json`, with the question on stderr.
   */
  terminal?: Ask | null;
  /** Set for commands that talk to the room. */
  session: Session | null;
  /** The terminal's width, when the output reaches one. */
  columns?: number | undefined;
  /** For a command that writes while it runs, such as `koala watch`. Tokens are hidden. */
  stdout?: ((text: string) => void) | undefined;
  stderr?: ((text: string) => void) | undefined;
  /** How long to wait for the room, when not the command's own default. */
  timeoutMs?: number | undefined;
  /** What was piped in. Only `koala statusline` reads it. */
  input?: (() => Promise<string>) | undefined;
}

export type Outcome =
  /** `value` is what `--json` prints. `text` is for a person. */
  | { ok: true; value: unknown; text: string; exit?: number }
  | { ok: true; invitations: Invitations }
  /** Printed as it is, once, so the link works, as invite links are. Nothing else is. */
  | { ok: true; signIn: SignIn }
  | { ok: false; error: CliError; invitations?: Invitations };

export interface Invitations {
  tokenStore: string;
  invites: { name: string; link: string }[];
  notice: string;
  remaining: string[];
  /** Set by `koala revoke`: whose tokens were cancelled. `tokensRevoked` is `null` when unknown. */
  revoked?: { memberId: string; name: string; tokensRevoked: number | null };
}

export interface SignIn {
  link: string;
  expiresAt: string;
  notice: string;
}

export interface Command {
  name: string;
  summary: string;
  flags?: Record<string, Flag>;
  /** How many plain words may follow the command. The default is none. */
  maxArgs?: number;
  /** True when it sends requests, which then need to know who is acting. */
  talksToRoom: boolean;
  /** True when an agent session is refused (api-v1, "People only"). */
  peopleOnly?: boolean;
  /** True when a plain word can be a secret, so it is never repeated. */
  secretArgs?: boolean;
  run: (context: Context) => Promise<Outcome>;
}

const GLOBAL_FLAGS: Record<string, Flag> = {
  json: { type: 'boolean', description: 'Print JSON.' },
  help: { type: 'boolean', description: 'Show help.' },
};
const VERSION_FLAG: Record<string, Flag> = {
  version: { type: 'boolean', description: 'Show the version.' },
};

/** Dashboard codes as core's redaction finds them, so a name such as `dash_board` stays. */
const DASHBOARD_CODE = /(?<![A-Za-z0-9])dash_[\w-]{32,}/g;

/** Hides room tokens, the code in an invite link, and dashboard codes. */
export const redact = (text: string) =>
  text
    .replace(/kc_[A-Za-z0-9_-]+/g, 'kc_[redacted]')
    .replace(/(\/join#)[^\s"'`]+/g, '$1[redacted]')
    .replace(DASHBOARD_CODE, 'dash_[redacted]');

function version(): string {
  const manifest = new URL('../package.json', import.meta.url);
  return (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version;
}

const rows = (entries: [string, string][]) => {
  const width = Math.max(...entries.map(([name]) => name.length));
  return entries.map(([name, about]) => `  ${name.padEnd(width)}  ${about}`).join('\n');
};

const flagRows = (flags: Record<string, Flag>): [string, string][] =>
  Object.entries(flags).map(([name, flag]) => [
    flag.type === 'string' ? `--${name} <value>` : `--${name}`,
    flag.description,
  ]);

function help(commands: readonly Command[], name: string | undefined): Outcome {
  if (name !== undefined) {
    const command = commands.find((c) => c.name === name);
    if (!command) return { ok: false, error: unknownCommand(name) };
    const flags = { ...command.flags, ...GLOBAL_FLAGS };
    return {
      ok: true,
      value: { name, summary: command.summary, flags },
      text: `koala ${name}: ${command.summary}\n\n${rows(flagRows(flags))}`,
    };
  }
  const listed = commands.map(({ name, summary }) => ({ name, summary }));
  const flags = { ...GLOBAL_FLAGS, ...VERSION_FLAG };
  const text = [
    'Usage: koala <command> [flags]',
    `Commands:\n${rows(listed.map((c) => [c.name, c.summary]))}`,
    `Flags:\n${rows(flagRows(flags))}`,
    `Exit codes:\n${rows(Object.entries(EXIT_MEANINGS))}`,
  ].join('\n\n');
  return { ok: true, value: { commands: listed, flags, exitCodes: EXIT_MEANINGS }, text };
}

const unknownCommand = (name: string) =>
  usageError(`There is no \`koala ${printable(name)}\` command.`);

function helpCommand(commands: () => readonly Command[]): Command {
  return {
    name: 'help',
    summary: 'Show the commands, or one command: koala help <command>.',
    maxArgs: 1,
    talksToRoom: false,
    run: async ({ args }) => help(commands(), args[0]),
  };
}

export const COMMANDS: readonly Command[] = [
  initCommand,
  joinCommand,
  connectCommand,
  uninstallCommand,
  doctorCommand,
  revokeCommand,
  exportCommand,
  forgetCommand,
  dashboardCommand,
  settingsCommand,
  ...everydayCommands,
  statuslineCommand,
  ...decideCommands,
  ...memoryCommands,
  ...transferCommands,
  taskCommand,
  ...watchCommands,
];

async function dispatch(argv: string[], io: Io, commands: Command[]): Promise<Outcome> {
  const at = argv.findIndex((word) => !word.startsWith('-'));
  const name = argv[at];
  const command = name === undefined ? undefined : commands.find((c) => c.name === name);
  if (name !== undefined && !command) return { ok: false, error: unknownCommand(name) };

  const flags = { ...GLOBAL_FLAGS, ...(command ? command.flags : VERSION_FLAG) };
  const { tokens } = parseArgs({
    args: argv.filter((_, index) => index !== at),
    options: Object.fromEntries(Object.entries(flags).map(([n, f]) => [n, { type: f.type }])),
    strict: false,
    allowPositionals: true,
    tokens: true,
  });

  const given: Record<string, string | boolean> = {};
  const lists: Record<string, string[]> = {};
  const args: string[] = [];
  const refuse = (message: string): Outcome => ({ ok: false, error: usageError(message) });
  for (const token of tokens) {
    if (token.kind === 'positional') args.push(token.value);
    if (token.kind !== 'option') continue;
    const flag = Object.hasOwn(flags, token.name) ? flags[token.name] : undefined;
    const shown = `\`${printable(token.rawName)}\``;
    if (!flag) return refuse(`There is no ${shown} flag here.`);
    if (flag.type === 'boolean') {
      if (token.value !== undefined) return refuse(`${shown} does not take a value.`);
      given[token.name] = true;
    } else {
      // A following flag is not a value. Write `--name=-x` for a value that starts with a dash.
      if (token.value === undefined || (!token.inlineValue && token.value.startsWith('-'))) {
        return refuse(`${shown} needs a value.`);
      }
      given[token.name] = token.value;
      if (flag.multiple) lists[token.name] = [...(lists[token.name] ?? []), token.value];
    }
  }
  if (args.length > (command?.maxArgs ?? 0)) {
    return refuse(
      command?.secretArgs
        ? `There are too many words after \`koala ${command.name}\`.`
        : `\`${printable(args[command?.maxArgs ?? 0] ?? '')}\` was not expected there.`,
    );
  }

  if (given['help']) return help(commands, command?.name);
  if (!command) {
    if (!given['version']) return help(commands, undefined);
    const current = version();
    return { ok: true, value: { version: current }, text: current };
  }

  let session: Session | null = null;
  if (command.peopleOnly) {
    const detected = detectSession(io.env);
    if (!detected.ok || detected.value.kind !== 'person') {
      const params = { reason: 'person-only' };
      return { ok: false, error: roomError({ code: 'roleDenied', params, message: '', next: '' }) };
    }
  }
  if (command.talksToRoom) {
    const detected = detectSession(io.env);
    if (!detected.ok) return { ok: false, error: localError(detected.code) };
    session = detected.value;
  }
  return command.run({
    env: io.env,
    cwd: io.cwd,
    flags: given,
    lists,
    args,
    session,
    prompt: createPrompt(given, given['json'] ? null : io.ask),
    terminal: io.ask,
    columns: io.columns,
    stdout: (text) => io.stdout(redact(text)),
    stderr: (text) => io.stderr(redact(text)),
    timeoutMs: io.timeoutMs,
    input: io.input,
  });
}

/** Runs one command line and returns the exit code. */
export async function run(
  argv: string[],
  io: Io,
  extra: readonly Command[] = COMMANDS,
): Promise<number> {
  const commands: Command[] = [helpCommand(() => commands), ...extra];
  const end = argv.indexOf('--');
  const json = argv.slice(0, end === -1 ? argv.length : end).includes('--json');
  let outcome: Outcome;
  try {
    outcome = await dispatch(argv, io, commands);
  } catch {
    // The thrown text is not shown: it could hold anything, a token included.
    outcome = { ok: false, error: localError('internal') };
  }

  const invitations = 'invitations' in outcome ? outcome.invitations : undefined;
  if (invitations && !json) {
    const links = invitations.invites.map(({ name, link }) => `${name}: ${link}`);
    const storage =
      invitations.tokenStore === 'file'
        ? 'The owner token is in a file only you can read.'
        : 'The owner token is in your keychain.';
    io.stdout(`${[...links, invitations.notice, storage].join('\n')}\n`);
  }
  if (outcome.ok && 'signIn' in outcome) {
    // The only place a dashboard code is printed. Redacting it would break the link.
    const { signIn } = outcome;
    io.stdout(json ? `${JSON.stringify(signIn)}\n` : `${signIn.link}\n${signIn.notice}\n`);
    return EXIT.ok;
  }
  if (outcome.ok) {
    if ('invitations' in outcome) {
      if (json) io.stdout(`${JSON.stringify(outcome.invitations)}\n`);
    } else io.stdout(redact(`${json ? JSON.stringify(outcome.value) : outcome.text}\n`));
    return 'invitations' in outcome ? EXIT.ok : (outcome.exit ?? EXIT.ok);
  }
  const { code, params, message, next, exit } = outcome.error;
  if (json) {
    const error = redact(JSON.stringify({ code, params, message, next }));
    io.stdout(
      `${invitations ? JSON.stringify({ ...JSON.parse(error), ...invitations }) : error}\n`,
    );
  } else io.stderr(redact(`${printable(message)}\n${printable(next)}\n`));
  return exit;
}
