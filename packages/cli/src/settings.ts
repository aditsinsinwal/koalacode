/**
 * KC-267. `koala settings retention`: the owner sees, and changes, how long the room keeps events
 * and content (api-v1, `GET /v1/settings` and `PATCH /v1/settings`).
 *
 * Purity: I/O through the saved connection, the room client and the prompt.
 * Reads: the arguments, flags, answers typed at a terminal and room replies.
 *
 * Shorter retention deletes data for good (D-121), so it is asked first, and a script must pass
 * `--yes`. What counts as shorter is what the dashboard's settings page counts (D-127).
 */
import { randomUUID } from 'node:crypto';
import {
  LIMITS,
  RETENTION_DAY_CHOICES,
  type Retention,
  type RetentionSettings,
} from '@koalacode/core';
import type { Command, Outcome } from './cli.ts';
import { type ClientError, createClient } from './client/index.ts';
import { loadConnection } from './config/index.ts';
import { type CliError, EXIT, localError, printable, roomError, usageError } from './errors.ts';
import { retention as parseRetention } from './init.ts';

const KINDS = ['events', 'content'] as const;
type Kind = (typeof KINDS)[number];
const NAMES: Record<Kind, string> = {
  events: 'Events (activity)',
  content: 'Content (decisions, tasks, handoffs and nudges)',
};

const SUMMARY =
  'Run koala settings retention to see how long the room keeps events and content. Owners change it with --events and --content.';

const { min, max } = LIMITS.retentionDays;
const DAY_CHOICES = `${RETENTION_DAY_CHOICES.slice(0, -1).join(', ')} or ${RETENTION_DAY_CHOICES.at(-1)}`;
const VALUES = `a number of days from ${min} to ${max}, such as ${DAY_CHOICES}, or until-deleted`;

/** As the dashboard's settings page says it (D-121). */
export const DELETED =
  'The server deletes what is older when it starts and once a day, open tasks and open handoffs included. Only the current goal always stays.';
export const FOR_GOOD = 'Nobody can bring it back, except from a backup.';

const length = (kept: Retention): string => {
  if (kept.keep === 'until-deleted') return 'until the owner deletes it';
  return kept.days === 1 ? '1 day' : `${kept.days} days`;
};
const listed = (retention: RetentionSettings) =>
  KINDS.map((kind) => `  ${NAMES[kind]}: ${length(retention[kind])}`).join('\n');

const days = (kept: Retention) => (kept.keep === 'days' ? kept.days : Number.POSITIVE_INFINITY);

/** Whether anything would be kept for less time than now, as the dashboard decides it. */
export const isShorter = (next: RetentionSettings, now: RetentionSettings): boolean =>
  KINDS.some((kind) => days(next[kind]) < days(now[kind]));

const same = (a: Retention, b: Retention) => a.keep === b.keep && days(a) === days(b);

/** What the room sent, checked as the API checks what it is sent. */
function isRetention(value: unknown): value is Retention {
  if (typeof value !== 'object' || value === null) return false;
  const kept = value as Record<string, unknown>;
  if (kept['keep'] === 'until-deleted') return true;
  const count = kept['days'];
  return (
    kept['keep'] === 'days' &&
    Number.isSafeInteger(count) &&
    Number(count) >= min &&
    Number(count) <= max
  );
}
function readRetention(settings: unknown): RetentionSettings | undefined {
  const sent = (settings as { retention?: unknown } | null)?.retention;
  if (typeof sent !== 'object' || sent === null) return undefined;
  const { events, content } = sent as Record<string, unknown>;
  return isRetention(events) && isRetention(content) ? { events, content } : undefined;
}

const BAD_ANSWER: CliError = {
  code: 'invalidInput',
  params: { field: 'retention', problem: 'bad-format' },
  message: 'The room server sent retention settings that koala cannot read.',
  next: 'Check that the server is a koalacode room server and is up to date.',
  exit: EXIT.refused,
};

function settingsError(error: ClientError): CliError {
  return error.code === 'roomUnreachable' &&
    'reason' in error.params &&
    error.params.reason === 'server-error'
    ? BAD_ANSWER
    : roomError(error);
}

/** Without a terminal, or with `--json`, the prompt cannot ask. */
const NEEDS_YES = (shown: string): CliError =>
  usageError(
    'Keeping data for less time needs `--yes` when koala cannot ask at a terminal.',
    `Shortening deletes data for good, except from a backup. Check what is kept now with \`koala settings retention\`, then run \`${shown} --yes\` if you are sure.`,
  );

export const settingsCommand: Command = {
  name: 'settings',
  summary: SUMMARY,
  maxArgs: 1,
  talksToRoom: true,
  // Changing retention deletes data, and an agent must never decide that (api-v1, "People only").
  peopleOnly: true,
  flags: {
    events: { type: 'string', description: `How long to keep events: ${VALUES}.` },
    content: {
      type: 'string',
      description: `How long to keep decisions, tasks, handoffs and nudges: ${VALUES}.`,
    },
    yes: { type: 'boolean', description: 'Keep data for less time without asking.' },
  },
  run: async (context): Promise<Outcome> => {
    const { flags, prompt } = context;
    const [setting] = context.args;
    if (setting !== 'retention') {
      const message =
        setting === undefined
          ? 'Name the setting: `koala settings retention`.'
          : `\`${printable(setting)}\` is not a setting koala can show. Use \`koala settings retention\`.`;
      return { ok: false, error: usageError(message, SUMMARY) };
    }

    // Every value is checked before anything is sent.
    const chosen: Partial<RetentionSettings> = {};
    for (const kind of KINDS) {
      const flag = flags[kind];
      if (flag === undefined) continue;
      const parsed = typeof flag === 'string' ? parseRetention(flag) : undefined;
      if (!parsed) {
        return {
          ok: false,
          error: usageError(
            `\`--${kind}\` takes a number of days from ${min} to ${max}, such as ${DAY_CHOICES}, or until-deleted.`,
            'Run `koala help settings` for the accepted values.',
          ),
        };
      }
      chosen[kind] = parsed;
    }

    const saved = loadConnection(context.cwd, { env: context.env, platform: process.platform });
    if (!saved.ok) return { ok: false, error: localError(saved.code) };
    const client = createClient({
      serverUrl: saved.value.serverUrl,
      token: saved.value.token,
      client: 'cli',
      correlationId: randomUUID(),
      timeoutMs: context.timeoutMs ?? 10_000,
    });

    // Owners only: the room refuses anyone else here, before anything changes.
    const current = await client.call('GET /v1/settings');
    if (!current.ok) return { ok: false, error: settingsError(current.error) };
    const now = readRetention(current.value);
    if (!now) return { ok: false, error: BAD_ANSWER };

    if (Object.keys(chosen).length === 0) {
      return {
        ok: true,
        value: { retention: now },
        text: `How long the room keeps data:\n${listed(now)}\n${DELETED}`,
      };
    }

    const next: RetentionSettings = { ...now, ...chosen };
    if (KINDS.every((kind) => same(next[kind], now[kind]))) {
      return {
        ok: true,
        value: { changed: false, retention: now },
        text: `Nothing was changed. The room already keeps data this long:\n${listed(now)}`,
      };
    }

    const shorter = isShorter(next, now);
    if (shorter) {
      const agreed = await prompt.confirm(
        'yes',
        `Keep data for less time? Nothing has changed yet.\nNow:\n${listed(now)}\nAfter the change:\n${listed(next)}\n${DELETED} ${FOR_GOOD}\nKeep data for less time?`,
      );
      if (!agreed.ok) {
        const typed = KINDS.filter((kind) => kind in chosen)
          .map(
            (kind) =>
              ` --${kind} ${next[kind].keep === 'days' ? days(next[kind]) : 'until-deleted'}`,
          )
          .join('');
        return { ok: false, error: NEEDS_YES(`koala settings retention${typed}`) };
      }
      if (!agreed.value) {
        return {
          ok: true,
          value: { changed: false, retention: now },
          text: 'Nothing was changed.',
        };
      }
    }

    const changed = await client.call('PATCH /v1/settings', { body: { retention: next } });
    if (!changed.ok) return { ok: false, error: settingsError(changed.error) };
    const after = readRetention(changed.value);
    if (!after) return { ok: false, error: BAD_ANSWER };
    const lines = [`The room now keeps data this long:\n${listed(after)}`];
    if (shorter) lines.push(`${DELETED} ${FOR_GOOD}`);
    return {
      ok: true,
      value: { changed: true, retention: after, before: now },
      text: lines.join('\n'),
    };
  },
};
