/**
 * KC-280. I/O through the saved connection, room client and terminal.
 * Reads the target member, room replies and confirmation.
 */
import { randomUUID } from 'node:crypto';
import { LIMITS, parseId } from '@koalacode/core';
import type { Command } from './cli.ts';
import { createClient } from './client/index.ts';
import { loadConnection } from './config/index.ts';
import { localError, roomError, usageError } from './errors.ts';

const memberName = new RegExp(`^[a-z0-9-]{1,${LIMITS.memberName}}$`);

export const forgetCommand: Command = {
  name: 'forget',
  summary: 'Permanently delete a member’s content and revoke access. Owners only.',
  maxArgs: 1,
  talksToRoom: true,
  peopleOnly: true,
  flags: { yes: { type: 'boolean', description: 'Confirm permanent deletion without asking.' } },
  async run({ args, cwd, env, prompt, timeoutMs }) {
    const [target] = args;
    if (!target) return { ok: false, error: usageError('Give koala forget a member name or id.') };
    const saved = loadConnection(cwd, { env, platform: process.platform });
    if (!saved.ok) return { ok: false, error: localError(saved.code) };
    const { serverUrl, token } = saved.value;
    const client = createClient({
      serverUrl,
      token,
      client: 'cli',
      correlationId: randomUUID(),
      timeoutMs: timeoutMs ?? 10_000,
    });
    const listed = await client.call('GET /v1/members');
    if (!listed.ok) return { ok: false, error: roomError(listed.error) };
    const { items } = listed.value;
    const matches = Array.isArray(items)
      ? items.filter(
          (item) =>
            item && item.state !== 'forgotten' && (item.id === target || item.name === target),
        )
      : [];
    const member = matches[0];
    if (
      matches.length !== 1 ||
      !member ||
      !parseId('id', member.id).ok ||
      typeof member.name !== 'string' ||
      !memberName.test(member.name)
    )
      return {
        ok: false,
        error: usageError(
          'Could not identify one member to forget.',
          'Check the member id with koala status.',
        ),
      };
    const agreed = await prompt.confirm(
      'yes',
      `Permanently delete what ${member.name} (${member.id}) wrote, replace their name and revoke access? This cannot be undone.`,
    );
    if (!agreed.ok) return agreed;
    if (!agreed.value)
      return { ok: true, value: { forgotten: false }, text: 'Nothing was changed.' };
    const result = await client.call('POST /v1/members/{id}/forget', { id: member.id, body: {} });
    if (!result.ok) return { ok: false, error: roomError(result.error) };
    return {
      ok: true,
      value: { forgotten: true, memberId: member.id },
      text: 'Deleted the member’s content, replaced their name and revoked access.',
    };
  },
};
