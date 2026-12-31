/**
 * KC-230. KC-267. Issue #133. Create a room and invite its members.
 * Purity: I/O through prompts, the local server and koalacode's private files.
 * Reads: flags, terminal answers, git metadata and server replies.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  FAIL_MODES,
  type Invite,
  LIMITS,
  parseRequest,
  RETENTION_DAY_CHOICES,
  type RequestOf,
  type Retention,
  type RetentionSettings,
  ROLES,
  SUGGESTED_SETTINGS,
} from '@koalacode/core';
import type { Command, Context, Invitations, Outcome } from './cli.ts';
import { type Client, createClient } from './client/index.ts';
import {
  loadConnection,
  prepareConnection,
  saveConnection,
  type TokenStore,
} from './config/index.ts';
import { isToken } from './config/keychain.ts';
import { timestamp, validName, validServerUrl } from './config/record.ts';
import { type CliError, localError, roomError, usageError } from './errors.ts';
import { parseInvite, parseServerUrl } from './invite.ts';
import type { Answer } from './prompt.ts';

const invalid = (message: string, next = 'Run `koala help init` for the accepted values.') =>
  ({ ok: false, error: usageError(message, next) }) as const;

const choices = `${RETENTION_DAY_CHOICES.join(', ')} days, a custom number of days (1–${LIMITS.retentionDays.max}), or until-deleted (keep until I delete it)`;

/** One retention value, as `--retention` and `koala settings retention` take it. */
export function retention(value: string | undefined): Retention | undefined {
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
const membersSetupHelp = `${membersHelp} Leave empty to start with just the owner.`;
export const loopback = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

type NewMember = RequestOf<'POST /v1/members'>;

async function askMembers({ prompt, flags }: Context, owner: string): Promise<Answer<NewMember[]>> {
  const list = await prompt.answer('members', flags['resume'] ? membersHelp : membersSetupHelp);
  if (!list.ok) return list;
  if (!flags['resume'] && /^[\s,]*$/.test(list.value)) return { ok: true, value: [] };
  const members: NewMember[] = [];
  const names = new Set([owner]);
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
  return { ok: true, value: members };
}

const TOKEN_IN_INVITE = new RegExp('kc' + '_[A-Za-z0-9_-]{43,}');

/** The link for an invite from the server, or `undefined` when the invite cannot be used. */
export function inviteLink(base: string, invite: Invite, setupCode?: string): string | undefined {
  const code = invite?.code;
  const link = `${base}/join#${code}`;
  if (
    typeof code !== 'string' ||
    code.search(TOKEN_IN_INVITE) >= 0 ||
    isToken(code) ||
    code === setupCode ||
    !parseInvite(link) ||
    !timestamp(invite.expiresAt)
  )
    return undefined;
  return link;
}

export async function inviteBase({ prompt }: Context, serverUrl: string): Promise<Answer<string>> {
  const network = await prompt.answer(
    'network',
    'Only this computer (local) or the server’s HTTPS address for other computers?',
    'local',
  );
  if (!network.ok) return network;
  if (network.value === 'local') return { ok: true, value: serverUrl };
  const base = parseServerUrl(network.value);
  if (!base?.startsWith('https://'))
    return invalid('Use local or the server’s HTTPS URL for --network.');
  return { ok: true, value: base };
}

function ownerMissing(error: CliError, uncertain = false): Outcome {
  return {
    ok: false,
    error: {
      ...error,
      message: uncertain
        ? 'Setup was interrupted. The room may exist without a saved owner sign-in.'
        : 'The room exists without a usable owner sign-in on this computer.',
      next: 'Check the server and your config folder. If the room was created, stop the server and keep its store aside. Start with a fresh store, run `koala uninstall` to clear any incomplete connection, then run `koala init` with the new setup code.',
    },
  };
}

async function issueInvites(
  client: Client,
  members: NewMember[],
  base: string,
  tokenStore: TokenStore,
  setupCode?: string,
): Promise<Outcome> {
  const local = loopback.test(new URL(base).hostname);
  const invitations: Invitations = {
    tokenStore,
    invites: [],
    remaining: [],
    notice:
      members.length === 0
        ? 'The room is ready with just the owner. No invitations were created.'
        : `Each invite link works once and expires after ${LIMITS.inviteHours} hours.${local ? ' These links work only on this computer.' : ''}`,
  };
  function failed(error: CliError, reason: string, next?: string): Outcome {
    const pending = members.slice(invitations.invites.length);
    invitations.remaining = pending.map(({ name }) => name);
    const list = pending.map(({ name, role }) => `${name}:${role}`).join(',');
    const network = local ? '' : ` --network '${base.replaceAll("'", "'\\''")}'`;
    return {
      ok: false,
      invitations,
      error: {
        ...error,
        message: `The room exists. ${reason} Still to invite: ${invitations.remaining.join(', ')}.`,
        next:
          next ?? `Check the server, then run \`koala init --resume --members ${list}${network}\`.`,
      },
    };
  }
  for (const body of members) {
    const added = await client.call('POST /v1/members', { body });
    let invite: Invite;
    if (added.ok) {
      if (added.value.member?.name !== body.name || added.value.member.role !== body.role)
        return failed(localError('invalidInput'), 'The server returned the wrong member.');
      invite = added.value.invite;
    } else {
      const { code, params } = added.error;
      if (
        setupCode !== undefined ||
        code !== 'invalidInput' ||
        !('problem' in params) ||
        params.problem !== 'name-taken'
      )
        return failed(roomError(added.error), `Could not invite ${body.name}.`);
      const listed = await client.call('GET /v1/members');
      if (!listed.ok || !Array.isArray(listed.value.items))
        return failed(
          listed.ok ? localError('invalidInput') : roomError(listed.error),
          'This server cannot renew a pending invite without a member list.',
          'Check the server version and restore member listing before renewing the invite.',
        );
      const prior = listed.value.items.find((item) => item?.name === body.name);
      if (prior?.state !== 'invited' || prior.role !== body.role || typeof prior.id !== 'string')
        return failed(
          localError('invalidInput'),
          `Check the role and membership of ${body.name} before retrying.`,
        );
      const result = await client.call('POST /v1/members/{id}/invites', { id: prior.id, body: {} });
      if (!result.ok)
        return failed(roomError(result.error), `Could not renew the invite for ${body.name}.`);
      invite = result.value;
    }
    const link = inviteLink(base, invite, setupCode);
    if (link === undefined)
      return failed(localError('invalidInput'), 'The server returned an invalid invite.');
    invitations.invites.push({ name: body.name, link });
  }
  return { ok: true, invitations };
}

export const initCommand: Command = {
  name: 'init',
  summary: 'Create a room, save the owner connection and print single-use invite links.',
  talksToRoom: true,
  peopleOnly: true,
  secretArgs: true,
  flags: {
    resume: {
      type: 'boolean',
      description:
        'Finish invitations with the saved owner connection, --members and optional --network.',
    },
    server: flag('Local server URL printed at startup.'),
    'setup-code': flag(
      'Prefer the prompt. Other programs can see the setup code in command-line flags.',
    ),
    name: flag('Room name.'),
    owner: flag('Your member name.'),
    members: flag(membersSetupHelp),
    retention: flag(`Required EVENTS,CONTENT. For each choose ${choices}.`),
    'fail-mode': flag(`When offline: ${FAIL_MODES.join(', ')}. Suggested: open-reads.`),
    'protected-paths': flag('Comma-separated protected globs, or none.'),
    'approval-policy': flag('Use suggested or supply a v1 approval policy as JSON.'),
    network: flag('Invite address: local for this machine or the server’s HTTPS URL.'),
  },
  run: async (context): Promise<Outcome> => {
    const { prompt, cwd, env } = context;
    const system = { env, platform: process.platform };
    const options = { client: 'cli', timeoutMs: 10_000, correlationId: randomUUID() } as const;
    if (context.flags['resume']) {
      if (
        Object.keys(context.flags).some(
          (key) => !['resume', 'members', 'network', 'json'].includes(key),
        )
      )
        return invalid('Use --resume with only --members, --network and --json.');
      const saved = loadConnection(cwd, system);
      if (!saved.ok) return { ok: false, error: localError(saved.code) };
      const { serverUrl, token, member } = saved.value;
      if (!loopback.test(new URL(serverUrl).hostname))
        return invalid('Resume from the local owner connection.');
      const members = await askMembers(context, member.name);
      if (!members.ok) return members;
      const base = await inviteBase(context, serverUrl);
      if (!base.ok) return base;
      return issueInvites(
        createClient({ ...options, serverUrl, token }),
        members.value,
        base.value,
        saved.value.tokenStore,
      );
    }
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
    if (!validName(name.value) || !validName(owner.value) || !validServerUrl(serverUrl))
      return invalid(
        'The room name, owner name or server address cannot be saved. Remove control and invisible characters.',
      );
    const members = await askMembers(context, owner.value);
    if (!members.ok) return members;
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
    const base = await inviteBase(context, serverUrl);
    if (!base.ok) return base;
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

    const store = prepareConnection(cwd, system);
    if (!store.ok) return { ok: false, error: localError(store.code) };
    if (existsSync(store.value.recordFile) || existsSync(store.value.tokenFile)) {
      return invalid(
        'This repository already has a room connection.',
        'Use a different repository or run `koala uninstall` first.',
      );
    }
    const created = await createClient({ ...options, serverUrl, token: setup.value }).call(
      'POST /v1/room',
      {
        body: room.value,
      },
    );
    if (!created.ok) {
      const error = roomError(created.error);
      const { code, params } = created.error;
      if (code === 'invalidInput' && 'problem' in params && params.problem === 'room-exists')
        return {
          ok: false,
          error: {
            ...error,
            next: `${error.next} If owner setup was interrupted and there is no sign-in, stop the server, preserve the old store, start with a fresh store, then run koala uninstall and koala init.`,
          },
        };
      return error.code === 'roomUnreachable' ? ownerMissing(error, true) : { ok: false, error };
    }
    const { room: identity, member, token, expiresAt } = created.value;
    if (identity?.name !== name.value || member?.name !== owner.value || member.role !== 'owner')
      return ownerMissing(localError('invalidInput'));
    const saved = saveConnection(
      cwd,
      { serverUrl, room: identity, member, token, expiresAt },
      system,
    );
    if (!saved.ok) return ownerMissing(localError(saved.code));
    return issueInvites(
      createClient({ ...options, serverUrl, token }),
      members.value,
      base.value,
      saved.value.tokenStore,
      setup.value,
    );
  },
};
