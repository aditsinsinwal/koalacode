/**
 * KC-265. `koala dashboard`: a one-time link that signs a browser in to the dashboard (D-124).
 *
 * Purity: I/O through the saved connection and the room client.
 * Reads: the saved connection, flags and the room's answer.
 *
 * The link signs in as this member. It is printed once, in full, and nowhere else: never in an
 * error, never in a log, and never as another program's argument, where anyone on the computer
 * could read it.
 */
import { randomUUID } from 'node:crypto';
import type { Command, Outcome } from './cli.ts';
import { createClient } from './client/index.ts';
import { loadConnection } from './config/index.ts';
import { isToken } from './config/keychain.ts';
import { timestamp } from './config/record.ts';
import { type CliError, EXIT, localError, roomError } from './errors.ts';
import { parseServerUrl } from './invite.ts';

/**
 * `dash_` (D-124, 2), then only what both a code (api-v1, "Validation") and the sign-in page
 * accept. Nothing is trimmed or repaired.
 */
const CODE = /^dash_[A-Za-z0-9_-]{1,256}$/;

const BAD_CODE: CliError = {
  code: 'invalidInput',
  params: {},
  message: 'The room server sent a dashboard link that koala will not print.',
  next: 'Run `koala dashboard` again. If it keeps happening, run `koala doctor`.',
  exit: EXIT.refused,
};

export const DASHBOARD_NOTICE =
  'This link signs you in to the dashboard as you. It works once and ends after 5 minutes. Do not share it or paste it into a chat or an agent: whoever opens it first acts as you.';

/**
 * `undefined` unless the code has its documented shape and nothing in it looks like a room token,
 * which the output would hide and which must never be printed.
 */
export function signInLink(base: string, code: unknown): string | undefined {
  if (typeof code !== 'string' || !CODE.test(code) || code.includes('kc_') || isToken(code))
    return undefined;
  return `${base}/dashboard/sign-in?code=${encodeURIComponent(code)}`;
}

export const dashboardCommand: Command = {
  name: 'dashboard',
  summary:
    'Print a one-time link that signs you in to the dashboard. It works once and ends after 5 minutes.',
  talksToRoom: true,
  // The link signs in as the person, so it must never reach an agent's transcript.
  peopleOnly: true,
  run: async (context): Promise<Outcome> => {
    const saved = loadConnection(context.cwd, { env: context.env, platform: process.platform });
    if (!saved.ok) return { ok: false, error: localError(saved.code) };
    const { serverUrl, token } = saved.value;
    const base = parseServerUrl(serverUrl);
    if (base === undefined) return { ok: false, error: localError('configInvalid') };
    const client = createClient({
      serverUrl: base,
      token,
      client: 'cli',
      correlationId: randomUUID(),
      timeoutMs: context.timeoutMs ?? 10_000,
    });
    const result = await client.call('POST /v1/dashboard/links', { body: {} });
    if (!result.ok) return { ok: false, error: roomError(result.error) };
    const { code, expiresAt } = result.value;
    const link = signInLink(base, code);
    if (link === undefined || !timestamp(expiresAt)) return { ok: false, error: BAD_CODE };
    return { ok: true, signIn: { link, expiresAt, notice: DASHBOARD_NOTICE } };
  },
};
