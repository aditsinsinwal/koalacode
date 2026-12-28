/**
 * KC-264. Issue #100. `koala revoke <member>`: the owner cancels a member's token and gets a new
 * invite link for them (api-v1, `POST /v1/members/{id}/revoke` and `POST /v1/members/{id}/invites`).
 *
 * Purity: I/O through the saved connection and the room client.
 * Reads: the arguments, flags and room replies.
 */
import { randomUUID } from 'node:crypto';
import { LIMITS } from '@koalacode/core';
import type { Command, Outcome } from './cli.ts';
import { createClient } from './client/index.ts';
import { loadConnection } from './config/index.ts';
import { type CliError, EXIT, localError, printable, roomError, usageError } from './errors.ts';
import { inviteBase, inviteLink, loopback } from './init.ts';

const SUMMARY =
  'Run koala revoke <member> to cancel a member’s token and print a new invite link for them. Owners only.';

const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

export const revokeCommand: Command = {
  name: 'revoke',
  summary: SUMMARY,
  maxArgs: 1,
  talksToRoom: true,
  peopleOnly: true,
  flags: {
    network: {
      type: 'string',
      description: 'Invite address: local for the saved server address, or the server’s HTTPS URL.',
    },
  },
  run: async (context): Promise<Outcome> => {
    const [target] = context.args;
    if (!target) return { ok: false, error: usageError('Name the member to revoke.', SUMMARY) };
    const saved = loadConnection(context.cwd, { env: context.env, platform: process.platform });
    if (!saved.ok) return { ok: false, error: localError(saved.code) };
    const { serverUrl, token, member: me, tokenStore } = saved.value;
    const client = createClient({
      serverUrl,
      token,
      client: 'cli',
      correlationId: randomUUID(),
      timeoutMs: 10_000,
    });

    // Owners only: anyone else is refused here, before anything changes.
    const listed = await client.call('GET /v1/members');
    if (!listed.ok) return { ok: false, error: roomError(listed.error) };
    const items = Array.isArray(listed.value.items) ? listed.value.items : [];
    const matches = items.filter(
      (item) =>
        item?.state !== 'forgotten' &&
        typeof item?.id === 'string' &&
        (item.id === target || item.name === target),
    );
    const member = matches.length === 1 ? matches[0] : undefined;
    if (!member) {
      const error: CliError = {
        code: 'notFound',
        params: { what: 'item' },
        message: `No member of the room is called ${printable(target)} or has that id.`,
        next: 'Check the name. `koala status` shows each active member’s name and id.',
        exit: EXIT.refused,
      };
      return { ok: false, error };
    }
    // Revoking yourself would also cancel the token this command needs for the new invite.
    if (member.id === me.id)
      return {
        ok: false,
        error: usageError(
          'You cannot revoke your own token with it.',
          'Ask another owner to run `koala revoke` for you.',
        ),
      };
    const name = printable(member.name);

    const base = await inviteBase(context, serverUrl);
    if (!base.ok) return base;

    const revoked = await client.call('POST /v1/members/{id}/revoke', { id: member.id, body: {} });
    if (!revoked.ok) return { ok: false, error: roomError(revoked.error) };
    const { tokensRevoked } = revoked.value;
    const count = Number.isSafeInteger(tokensRevoked) && tokensRevoked >= 0 ? tokensRevoked : null;

    const retry = `Check the server, then run \`koala revoke ${quoted(name)}\` again. It issues a new invite link, and ${name} has nothing left to revoke.`;
    const invited = await client.call('POST /v1/members/{id}/invites', { id: member.id, body: {} });
    const link = invited.ok ? inviteLink(base.value, invited.value) : undefined;
    if (link === undefined) {
      const cause = invited.ok ? localError('invalidInput') : roomError(invited.error);
      return {
        ok: false,
        error: {
          ...cause,
          params: { ...(cause.params as object), revoked: true, memberId: member.id },
          message: `${name}'s old token is revoked and no longer works, but the new invite link could not be issued. ${cause.message}`,
          next: retry,
        },
      };
    }

    const local = loopback.test(new URL(base.value).hostname);
    return {
      ok: true,
      invitations: {
        tokenStore,
        invites: [{ name: member.name, link }],
        remaining: [],
        revoked: { memberId: member.id, name: member.name, tokensRevoked: count },
        notice: [
          `${name}'s old token is revoked and no longer works, and so is any unused invite link for ${name}.`,
          `Send ${name} the new link privately. It works once and expires after ${LIMITS.inviteHours} hours.${local ? ' It works only on this computer.' : ''}`,
          `${name} runs \`koala uninstall\`, then \`koala join '<invite-link>'\` with it.`,
        ].join('\n'),
      },
    };
  },
};
