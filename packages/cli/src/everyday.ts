/**
 * KC-233. I/O through the saved connection and room client.
 * Reads command arguments, the detected session and room replies.
 */
import { randomUUID } from 'node:crypto';
import type { Command, Context, Flag } from './cli.ts';
import { type Client, type ClientResult, createClient } from './client/index.ts';
import { loadConnection } from './config/index.ts';
import { localError, printable, printableText, roomError, usageError } from './errors.ts';

/** Fields that name something to claim or approve, whose hidden characters are all written out. */
const STRICT_KEYS = /glob|path|command|branch|worktree|name|^id$|Id$/i;

function display(value: unknown, indent = '', strict = false): string {
  if (Array.isArray(value))
    return value.map((item) => display(item, indent, strict)).join('\n\n') || `${indent}None`;
  if (value && typeof value === 'object') {
    return (
      Object.entries(value)
        .map(([key, item]) => {
          const label = key.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
          const exact = strict || STRICT_KEYS.test(key);
          return (
            indent +
            printable(label) +
            ': ' +
            (item && typeof item === 'object'
              ? `\n${display(item, `${indent}  `, exact)}`
              : // Later lines go deeper than this item's fields, so text cannot pass for one.
                display(item, `${indent}  `, exact).slice(indent.length + 2))
          );
        })
        .join('\n') || 'Done.'
    );
  }
  return (
    indent +
    String(value ?? '—')
      .split('\n')
      .map(strict ? printable : printableText)
      .join(`\n${indent}  `)
  );
}

/**
 * Breaks long lines deeper than their field, because a terminal would break them at its edge
 * and member text would then start a line where a field could be.
 */
function wrap(text: string, columns: number): string {
  return text
    .split('\n')
    .map((line) => {
      // Two cells stay free, so a wide character after the indent still fits.
      const indent = ' '.repeat(Math.max(0, Math.min(line.search(/\S|$/) + 4, columns - 2)));
      let used = 0;
      let wrapped = '';
      for (const character of line) {
        // Anything outside ASCII may take two cells.
        const cells = character > '~' ? 2 : 1;
        if (used > indent.length && used + cells > columns) {
          wrapped += `\n${indent}`;
          used = indent.length;
        }
        wrapped += character;
        used += cells;
      }
      return wrapped;
    })
    .join('\n');
}

export function everyday(
  name: string,
  summary: string,
  maxArgs: number,
  action: (client: Client, context: Context) => Promise<ClientResult<unknown> | undefined>,
  flags: Record<string, Flag> = {},
  peopleOnly = false,
): Command {
  return {
    name,
    summary,
    maxArgs,
    flags,
    peopleOnly,
    talksToRoom: true,
    secretArgs: true,
    async run(context) {
      const saved = loadConnection(context.cwd, { env: context.env, platform: process.platform });
      if (!saved.ok) return { ok: false, error: localError(saved.code) };
      const { serverUrl, token } = saved.value;
      const client = createClient({
        serverUrl,
        token,
        client: 'cli',
        correlationId: randomUUID(),
        timeoutMs: 10000,
        sessionId: context.session?.kind === 'agent' ? context.session.sessionId : undefined,
      });
      const result = await action(client, context);
      if (!result)
        return {
          ok: false,
          error: usageError(`Check the arguments for koala ${name}.`, summary),
        };
      if (!result.ok) return { ok: false, error: roomError(result.error) };
      const text = display(result.value);
      return {
        ok: true,
        value: result.value,
        text: context.columns ? wrap(text, context.columns) : text,
      };
    },
  };
}

export const everydayCommands = [
  everyday(
    'status',
    'Show the room, your role, leases, pending approvals and unread nudges.',
    0,
    (client) => client.call('GET /v1/status'),
  ),
  everyday(
    'claim',
    'Run koala claim <glob> to reserve a path.',
    1,
    async (client, { args: [glob] }) =>
      glob ? client.call('POST /v1/leases', { body: { globs: [glob] } }) : undefined,
  ),
  everyday(
    'release',
    'Run koala release <lease-id> using the id from koala status.',
    1,
    async (client, { args: [id] }) =>
      id ? client.call('DELETE /v1/leases/{id}', { id }) : undefined,
  ),
  ...['approve', 'deny'].map((name) =>
    everyday(
      name,
      `Run koala ${name} <approval-id> in your own terminal using the id from koala status.`,
      1,
      async (client, { args: [id] }) =>
        id
          ? client.call('POST /v1/approvals/{id}/decision', {
              id,
              body: { decision: name === 'approve' ? 'approved' : 'denied' },
            })
          : undefined,
      {},
      true,
    ),
  ),
];
