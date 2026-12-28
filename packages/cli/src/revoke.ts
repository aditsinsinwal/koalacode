/**
 * KC-264. Issue #100. `koala revoke <member>`: the owner cancels a member's token and gets a new
 * invite link for them (api-v1, `POST /v1/members/{id}/revoke` and `POST /v1/members/{id}/invites`).
 *
 * Purity: I/O through the saved connection, the room client and the prompt.
 * Reads: the arguments, flags, answers typed at a terminal and room replies.
 */
import { randomUUID } from 'node:crypto';
import { LIMITS, parseId } from '@koalacode/core';
import type { Command, Outcome } from './cli.ts';
import { createClient } from './client/index.ts';
import { loadConnection } from './config/index.ts';
import { EXIT, localError, printable, roomError, usageError } from './errors.ts';
import { inviteBase, inviteLink, loopback } from './init.ts';

const SUMMARY =
  'Run koala revoke <member> to cancel a member’s token and print a new invite link for them. Owners only.';

/** As core checks a member name (api-v1, `POST /v1/members`). Nothing else is ever printed. */
const MEMBER_NAME = new RegExp(`^[a-z0-9-]{1,${LIMITS.memberName}}$`);

interface Listed {
  id: string;
  name: string;
  role: unknown;
  state: unknown;
}

const isListed = (item: unknown): item is Listed => {
  if (typeof item !== 'object' || item === null) return false;
  const { id, name } = item as Record<string, unknown>;
  return parseId('id', id).ok && typeof name === 'string';
};

const refused = (code: string, message: string, next: string, params: object = {}): Outcome => ({
  ok: false,
  error: { code, params, message, next, exit: EXIT.refused },
});

/** What the revoke did, from `tokensRevoked`. `null` when the room did not say. */
function revokedSentence(name: string, count: number | null): string {
  if (count === 0)
    return `${name} had no token to revoke, and any unused invite link for ${name} no longer works.`;
  if (count === null)
    return `${name}'s old tokens, if any, are revoked and no longer work, and so is any unused invite link for ${name}.`;
  const tokens = count === 1 ? '1 token was' : `${count} tokens were`;
  return `${name}'s old token no longer works: ${tokens} revoked, and so was any unused invite link for ${name}.`;
}

export const revokeCommand: Command = {
  name: 'revoke',
  summary: SUMMARY,
  maxArgs: 1,
  talksToRoom: true,
  peopleOnly: true,
  flags: {
    yes: { type: 'boolean', description: 'Revoke without asking.' },
    network: {
      type: 'string',
      description: 'Invite address: local for the saved server address, or the server’s HTTPS URL.',
    },
  },
  run: async (context): Promise<Outcome> => {
    const { flags, prompt } = context;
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
      timeoutMs: context.timeoutMs ?? 10_000,
    });

    // Owners only: anyone else is refused here, before anything changes.
    const listed = await client.call('GET /v1/members');
    if (!listed.ok) return { ok: false, error: roomError(listed.error) };
    const items = (Array.isArray(listed.value.items) ? listed.value.items : []).filter(isListed);
    const present = items.filter((item) => item.state !== 'forgotten');
    const byId = present.filter((item) => item.id === target);
    const matches = byId.length > 0 ? byId : present.filter((item) => item.name === target);
    const shown = printable(target);
    if (matches.length > 1)
      return refused(
        'invalidInput',
        `More than one member is called ${shown}.`,
        `Run \`koala revoke\` with the member id instead: ${matches.map((m) => m.id).join(', ')}.`,
        { field: 'member', problem: 'ambiguous' },
      );
    const member = matches.length === 1 ? matches[0] : undefined;
    if (!member)
      return refused(
        'notFound',
        `No member of the room is called ${shown} or has that id.`,
        'Check the name. `koala status` shows each active member’s name and id.',
        { what: 'item' },
      );
    // A name that is not a valid member name is never printed, and nothing is changed.
    if (!MEMBER_NAME.test(member.name))
      return refused(
        'invalidInput',
        'The room sent a member name that koala cannot show safely. Nothing was changed.',
        'Check that the server is a koalacode room server and is up to date.',
        { field: 'member.name', problem: 'bad-format' },
      );
    const name = member.name;

    // Revoking yourself would also cancel the token this command needs for the new invite.
    if (member.id === me.id) {
      const otherOwner = present.some(
        (item) => item.id !== me.id && item.role === 'owner' && item.state === 'active',
      );
      return {
        ok: false,
        error: usageError(
          'You cannot revoke your own token with it.',
          otherOwner
            ? `Ask another owner to run \`koala revoke ${name}\` for you.`
            : `You are the only owner. On the server's computer, add another with \`koala init --resume --members <new-name>:owner\`, then ask them to run \`koala revoke ${name}\` for you.`,
        ),
      };
    }

    const base = await inviteBase(context, serverUrl);
    if (!base.ok) return base;

    const agreed = await prompt.confirm(
      'yes',
      `koala revoke will cancel every token and unused invite link of ${name} (${member.id}), end their sessions and free their leases, then print a new invite link for ${name}. Revoke ${name}?`,
    );
    if (!agreed.ok) return agreed;
    if (!agreed.value) return { ok: true, value: { revoked: false }, text: 'Nothing was changed.' };

    // The retry names the address that was chosen, by flag or at the prompt, and the member by id.
    const quoted = `'${base.value.replaceAll("'", "'\\''")}'`;
    const network = base.value === serverUrl ? 'local' : quoted;
    const again = `koala revoke --network ${network} --yes${flags['json'] ? ' --json' : ''} ${member.id.startsWith('-') ? '-- ' : ''}${member.id}`;
    const safe = `It is safe to run again: it issues a new invite link, and revokes anything ${name} still has.`;

    const revoked = await client.call('POST /v1/members/{id}/revoke', { id: member.id, body: {} });
    if (!revoked.ok) {
      const error = roomError(revoked.error);
      if (error.code !== 'roomUnreachable') return { ok: false, error };
      return {
        ok: false,
        error: {
          ...error,
          params: { ...(error.params as object), revoked: null, memberId: member.id },
          message: `The room server did not answer, so koala cannot tell whether ${name}'s tokens were revoked. ${error.message}`,
          next: `Check the server, then run \`${again}\`. ${safe}`,
        },
      };
    }
    const { tokensRevoked } = revoked.value;
    const count = Number.isSafeInteger(tokensRevoked) && tokensRevoked >= 0 ? tokensRevoked : null;
    const done = revokedSentence(name, count);

    const invited = await client.call('POST /v1/members/{id}/invites', { id: member.id, body: {} });
    const link = invited.ok ? inviteLink(base.value, invited.value) : undefined;
    if (link === undefined) {
      const cause = invited.ok ? localError('invalidInput') : roomError(invited.error);
      const unknown = cause.code === 'roomUnreachable';
      const first =
        cause.code === 'rateLimited' ? `${cause.next} Then run` : 'Check the server, then run';
      return {
        ok: false,
        error: {
          ...cause,
          params: { ...(cause.params as object), revoked: true, memberId: member.id },
          message: unknown
            ? `${done} The room server did not answer the request for a new invite link, so koala cannot tell whether one was issued. ${cause.message}`
            : `${done} The new invite link could not be issued. ${cause.message}`,
          next: `${first} \`${again}\`. ${safe}`,
        },
      };
    }

    const local = loopback.test(new URL(base.value).hostname);
    return {
      ok: true,
      invitations: {
        tokenStore,
        invites: [{ name, link }],
        remaining: [],
        revoked: { memberId: member.id, name, tokensRevoked: count },
        notice: [
          done,
          `Send ${name} the new link privately. It works once and expires after ${LIMITS.inviteHours} hours.${local ? ' It works only on this computer.' : ''}`,
          `${name} runs \`koala uninstall\`, then \`koala join '<invite-link>'\` with it.`,
        ].join('\n'),
      },
    };
  },
};
