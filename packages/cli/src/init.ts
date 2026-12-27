/**
 * KC-230. Create a room and invite its members.
 * Purity: I/O through prompts, the local server and koalacode's private files.
 * Reads: flags, terminal answers, git metadata and server replies.
 */
import { existsSync } from 'node:fs';
import {
  FAIL_MODES,
  LIMITS,
  parseRequest,
  RETENTION_DAY_CHOICES,
  type RequestOf,
  type Retention,
  type RetentionSettings,
  ROLES,
  SUGGESTED_SETTINGS,
} from '@koalacode/core';
import type { Command, Context, Outcome } from './cli.ts';
import { createClient } from './client/index.ts';
import { prepareConnection, saveConnection } from './config/index.ts';
import { localError, roomError, usageError } from './errors.ts';
import { parseInvite, parseServerUrl } from './invite.ts';
import type { Answer } from './prompt.ts';

const invalid = (message: string, next = 'Run `koala help init` for the accepted values.') =>
  ({ ok: false, error: usageError(message, next) }) as const;

const choices = `${RETENTION_DAY_CHOICES.join(', ')} days, a custom number of days (1–${LIMITS.retentionDays.max}), or until-deleted (keep until I delete it)`;

function retention(value: string | undefined): Retention | undefined {
  if (value === 'until-deleted') return { keep: 'until-deleted' };
  if (!value || !/^[1-9]\d*$/.test(value) || Number(value) > LIMITS.retentionDays.max)
    return undefined;
  return { keep: 'days', days: Number(value) };
}

async function askRetention({ flags, prompt }: Context): Promise<Answer<RetentionSettings>> {
  const flag = flags['retention'];
  const pair = typeof flag === 'string' ? flag.split(',') : undefined;
  const missing = invalid(
    'Choose retention for both events and content.',
    'Pass `--retention EVENTS,CONTENT` using days or until-deleted for each.',
  );
  if (pair && pair.length !== 2) return missing;
  async function choose(kind: string, index: number) {
    if (pair) return retention(pair[index]);
    const answer = await prompt.answer('retention', `Retention for ${kind}: ${choices}?`);
    return answer.ok ? retention(answer.value) : undefined;
  }
  const events = await choose('events', 0);
  if (!events) return missing;
  const content = await choose('content', 1);
  if (!content) return missing;
  return { ok: true, value: { events, content } };
}

const flag = (description: string) => ({ type: 'string', description }) as const;
const membersHelp = `Members as name:role separated by commas. Roles: ${ROLES.join(', ')}.`;
const loopback = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

export const initCommand: Command = {
  name: 'init',
  summary:
    'Create a room, save the owner connection in private files and print single-use invite links.',
  talksToRoom: true,
  peopleOnly: true,
  secretArgs: true,
  flags: {
    server: flag('Local server URL printed at startup.'),
    'setup-code': flag('One-time setup code from the server terminal.'),
    name: flag('Room name.'),
    owner: flag('Your member name.'),
    members: flag(membersHelp),
    retention: flag(`Required EVENTS,CONTENT. For each choose ${choices}.`),
    'fail-mode': flag(`When offline: ${FAIL_MODES.join(', ')}. Suggested: open-reads.`),
    'protected-paths': flag('Comma-separated protected globs, or none.'),
    'approval-policy': flag('Use suggested or supply a v1 approval policy as JSON.'),
    network: flag('Invite address: local for this machine or a private HTTPS URL.'),
  },
  run: async (context): Promise<Outcome> => {
    const { prompt, cwd, env } = context;
    const server = await prompt.answer('server', 'Local server URL?');
    if (!server.ok) return server;
    const serverUrl = parseServerUrl(server.value);
    if (!serverUrl || !loopback.test(new URL(serverUrl).hostname))
      return invalid('Use a loopback URL for --server.');
    const setup = await prompt.answer('setup-code', 'Setup code from the server terminal?');
    if (!setup.ok) return setup;
    const name = await prompt.answer('name', 'Room name?');
    if (!name.ok) return name;
    const owner = await prompt.answer(
      'owner',
      'Your member name (lowercase letters, digits and hyphens)?',
    );
    if (!owner.ok) return owner;
    const list = await prompt.answer('members', membersHelp);
    if (!list.ok) return list;
    const members: RequestOf<'POST /v1/members'>[] = [];
    const names = new Set([owner.value]);
    for (const entry of list.value.split(',')) {
      const [name, role, extra] = entry.trim().split(':');
      const member = parseRequest('POST /v1/members', { name, role });
      if (!member.ok || extra !== undefined || names.has(member.value.name)) {
        return invalid(
          'Each entry in --members needs a unique member name and a valid role.',
          membersHelp,
        );
      }
      names.add(member.value.name);
      members.push(member.value);
    }
    const retention = await askRetention(context);
    if (!retention.ok) return retention;
    const defaults = SUGGESTED_SETTINGS;
    const mode = await prompt.answer(
      'fail-mode',
      `Offline fail mode (${FAIL_MODES.join(', ')})?`,
      defaults.failMode,
    );
    if (!mode.ok) return mode;
    const paths = await prompt.answer(
      'protected-paths',
      'Protected paths (comma-separated globs or none)?',
      defaults.protectedPaths.join(','),
    );
    if (!paths.ok) return paths;
    const policy = await prompt.answer(
      'approval-policy',
      `Approval policy (suggested or custom JSON)?\n${JSON.stringify(defaults.approvalPolicy)}`,
      'suggested',
    );
    if (!policy.ok) return policy;
    let approvalPolicy: unknown = defaults.approvalPolicy;
    if (policy.value !== 'suggested') {
      try {
        approvalPolicy = JSON.parse(policy.value);
      } catch {
        return invalid('Use suggested or valid JSON for --approval-policy.');
      }
    }
    const network = await prompt.answer(
      'network',
      'Reachable on this machine only (local) or at which private HTTPS URL?',
      'local',
    );
    if (!network.ok) return network;
    const base = network.value === 'local' ? serverUrl : parseServerUrl(network.value);
    if (!base || (network.value !== 'local' && !base.startsWith('https://')))
      return invalid('Use local or a private HTTPS URL for --network.');
    const room = parseRequest('POST /v1/room', {
      setupCode: setup.value,
      ownerName: owner.value,
      settings: {
        ...defaults,
        roomName: name.value,
        retention: retention.value,
        failMode: mode.value,
        protectedPaths:
          paths.value === 'none' ? [] : paths.value.split(',').map((path) => path.trim()),
        approvalPolicy,
      },
    });
    if (!room.ok) return invalid(`Check the value for ${room.params.field ?? 'room settings'}.`);

    const system = { env, platform: process.platform, fileOnly: true };
    const store = prepareConnection(cwd, system);
    if (!store.ok) return { ok: false, error: localError(store.code) };
    if (existsSync(store.value.recordFile) || existsSync(store.value.tokenFile)) {
      return invalid(
        'This repository already has a room connection.',
        'Use a different repository or run `koala uninstall` first.',
      );
    }
    const options = { serverUrl, client: 'cli', timeoutMs: 10_000 } as const;
    const created = await createClient({ ...options, token: setup.value }).call('POST /v1/room', {
      body: room.value,
    });
    if (!created.ok) return { ok: false, error: roomError(created.error) };
    const { room: identity, member, token, expiresAt } = created.value;
    if (identity?.name !== name.value || member?.name !== owner.value || member.role !== 'owner')
      return { ok: false, error: localError('invalidInput') };
    const saved = saveConnection(
      cwd,
      { serverUrl, room: identity, member, token, expiresAt },
      system,
    );
    if (!saved.ok) return { ok: false, error: localError(saved.code) };
    const client = createClient({ ...options, token });
    const invites = [];
    for (const body of members) {
      const result = await client.call('POST /v1/members', { body });
      if (!result.ok) {
        const error = roomError(result.error);
        return {
          ok: false,
          error: {
            ...error,
            message: `The room was created, but inviting ${body.name} failed. ${error.message}`,
            next: `Keep the saved owner connection. ${error.next}`,
          },
        };
      }
      const code = result.value.invite?.code;
      const link = `${base}/join#${code}`;
      if (
        result.value.member?.name !== body.name ||
        result.value.member.role !== body.role ||
        typeof code !== 'string' ||
        code.startsWith('kc_') ||
        code === setup.value ||
        !parseInvite(link)
      )
        return { ok: false, error: localError('invalidInput') };
      invites.push({ name: body.name, link });
    }
    return { ok: true, invites };
  },
};
