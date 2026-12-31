/**
 * KC-242. `koala statusline`: the one line Claude Code shows under its prompt, with the room, your
 * role, your leases, pending approvals, unread nudges and open handoffs (brief §7). `--setup`
 * prints the settings block a person adds to Claude Code: koalacode never writes Claude Code's
 * settings (brief §2.2, D-210, D-213).
 *
 * Purity: I/O through the saved connection and the room client.
 * Reads: the JSON Claude Code writes on stdin (only `workspace.current_dir` and `cwd`), this
 * repository's room connection, and `GET /v1/status`.
 *
 * Claude Code blanks the line when the command exits non-zero, so every problem is a short line
 * and exit 0. Member text (the room name) is shown on one line, with hidden characters written out.
 */
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Command, Context, Outcome } from './cli.ts';
import { createClient } from './client/index.ts';
import { loadConnection } from './config/index.ts';
import { printable } from './errors.ts';

/** Claude Code cancels a running status line when the next update comes, so it stays short. */
export const STATUS_LINE_MS = 3000;
const NAME_CHARS = 40;

export const SETUP_BLOCK = {
  statusLine: { type: 'command', command: 'koala statusline', padding: 0, refreshInterval: 30 },
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The session's folder from Claude Code's input, or `undefined` to use the process's own. */
export function inputFolder(input: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return undefined;
  }
  if (!isObject(parsed)) return undefined;
  const workspace = isObject(parsed['workspace']) ? parsed['workspace'] : {};
  return [workspace['current_dir'], parsed['cwd']].find(
    (value): value is string => typeof value === 'string' && isAbsolute(value) && isFolder(value),
  );
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

const plural = (value: number | undefined, one: string, many: string) =>
  value === undefined ? `? ${many}` : `${value} ${value === 1 ? one : many}`;

function shorten(text: string): string {
  const characters = Array.from(printable(text.replace(/\s+/g, ' ').trim()));
  return characters.length > NAME_CHARS
    ? `${characters.slice(0, NAME_CHARS - 1).join('')}…`
    : characters.join('');
}

/**
 * The member's leases: live or pending, and theirs by the server's rule, `reservedFor ?? memberId`,
 * so a lease being handed to someone counts for them. `undefined` when it cannot be told.
 */
function countLeases(list: unknown, me: unknown): number | undefined {
  if (!Array.isArray(list) || typeof me !== 'string') return undefined;
  let mine = 0;
  for (const lease of list) {
    if (!isObject(lease) || typeof lease['state'] !== 'string') return undefined;
    const reserved = lease['reservedFor'] ?? null;
    if (
      typeof lease['memberId'] !== 'string' ||
      (reserved !== null && typeof reserved !== 'string')
    ) {
      return undefined;
    }
    const owner = reserved ?? lease['memberId'];
    if ((lease['state'] === 'live' || lease['state'] === 'pending') && owner === me) mine += 1;
  }
  return mine;
}

/** The line for a `GET /v1/status` answer. A value that is missing or malformed shows as `?`. */
export function statusLine(status: unknown): { line: string; value: Record<string, unknown> } {
  const body = isObject(status) ? status : {};
  const room = isObject(body['room']) && typeof body['room']['name'] === 'string';
  const me = isObject(body['me']) ? body['me'] : {};
  const role =
    typeof me['role'] === 'string' && /^[a-z-]{1,32}$/.test(me['role']) ? me['role'] : '?';
  const leases = countLeases(body['leases'], me['id']);
  const approvals = Array.isArray(body['approvals']) ? body['approvals'].length : undefined;
  const nudges = count(body['unreadNudges']);
  const handoffs = count(body['openHandoffs']);
  const name = room ? shorten((body['room'] as { name: string }).name) : '?';
  const parts = [
    `koala ${name}`,
    role,
    plural(leases, 'lease', 'leases'),
    plural(approvals, 'approval', 'approvals'),
    plural(nudges, 'nudge', 'nudges'),
    ...(handoffs === 0 ? [] : [plural(handoffs, 'handoff', 'handoffs')]),
  ];
  return {
    line: parts.join(' · '),
    value: {
      room: room ? (body['room'] as { name: string }).name : null,
      role: role === '?' ? null : role,
      leases: leases ?? null,
      approvals: approvals ?? null,
      unreadNudges: nudges ?? null,
      openHandoffs: handoffs ?? null,
    },
  };
}

function setup(): Outcome {
  const block = JSON.stringify(SETUP_BLOCK, null, 2);
  return {
    ok: true,
    value: { settings: SETUP_BLOCK },
    text: [
      'koalacode does not change Claude Code settings itself. To show the room under the Claude Code prompt, add this to',
      'one settings file yourself:',
      '',
      block,
      '',
      '- `.claude/settings.local.json` in this repository: only you, only here.',
      '- `~/.claude/settings.json`: every project. In a repository with no room the line is empty.',
      '',
      'Claude Code shows one status line, so this replaces any you have. `koala` must be on your PATH.',
      'To remove it, delete the `statusLine` entry.',
    ].join('\n'),
  };
}

const said = (line: string, value: Record<string, unknown>): Outcome => ({
  ok: true,
  value,
  text: line,
});

export const statuslineCommand: Command = {
  name: 'statusline',
  summary: 'One line for the Claude Code status line. `--setup` shows how to add it.',
  flags: {
    setup: { type: 'boolean', description: 'Show the settings block to add to Claude Code.' },
  },
  // It reads only, as the person, and must never be refused: a refusal blanks the line.
  talksToRoom: false,
  run: async (context: Context) => {
    if (context.flags['setup']) return setup();
    const input = context.input ? await context.input() : '';
    const cwd = inputFolder(input) ?? context.cwd;
    const saved = loadConnection(cwd, { env: context.env, platform: process.platform });
    // A repository with no room shows nothing.
    if (!saved.ok) {
      return saved.code === 'notConnected' || saved.code === 'notARepository'
        ? said('', { connected: false })
        : said("koala: this repository's room connection cannot be read. Run `koala doctor`.", {
            connected: false,
            code: saved.code,
          });
    }
    const client = createClient({
      serverUrl: saved.value.serverUrl,
      token: saved.value.token,
      client: 'cli',
      correlationId: randomUUID(),
      timeoutMs: context.timeoutMs ?? STATUS_LINE_MS,
    });
    const reply = await client.call('GET /v1/status');
    if (!reply.ok) {
      const line =
        reply.error.code === 'roomUnreachable'
          ? 'koala: the room is not answering.'
          : 'koala: the room refused the status request. Run `koala status`.';
      return said(line, { connected: true, code: reply.error.code });
    }
    const { line, value } = statusLine(reply.value);
    return said(line, { connected: true, ...value });
  },
};
