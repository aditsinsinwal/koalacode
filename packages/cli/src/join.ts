/**
 * KC-231. Issue #115. Issue #68. Issue #132. KC-291. KC-292. KC-297. `koala join [<invite-link>]`, and
 * `koala uninstall`, which removes what `join` added. Without the link, `join` asks for it at a
 * terminal without showing it. After joining, it offers to connect Claude Code through
 * `./connect.ts` and to set Codex up for this project through `./codex-connect.ts`, and asks first
 * for each.
 *
 * Purity: I/O. Calls the server named in the link, and saves through `./config`.
 * Reads: the link, as an argument or typed, and koalacode's own files and keychain entries. Never
 * a file of Claude Code's or Codex's own: only Claude Code's own plugin commands change Claude
 * Code, and for Codex only the project's `.codex/hooks.json` and `.codex/config.toml` are written.
 *
 * The invite code and the token are never put in output or errors.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { Command, Context, Outcome } from './cli.ts';
import { createClient } from './client/index.ts';
import { connectCodex } from './codex-connect.ts';
import {
  loadConnection,
  prepareConnection,
  removeConnection,
  type System,
  saveConnection,
} from './config/index.ts';
import { findKeychain } from './config/keychain.ts';
import { connectClaudeCode } from './connect.ts';
import { EXIT, localError, roomError, usageError } from './errors.ts';
import { hookState } from './hook-state.ts';
import { parseInvite } from './invite.ts';
import { bullets, describeStore, remainingSteps, type Step } from './setup.ts';

/** A person is waiting, so this is longer than a hook's deadline. */
const TIMEOUT_MS = 10_000;
const SPENT = 'The invite is now used, so ask the room owner for a new one once this is fixed.';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const yes = { type: 'boolean', description: 'Make the changes without asking.' } as const;
const unchanged = (value: object): Outcome => ({ ok: true, value, text: 'Nothing was changed.' });

/** What `join` offers for each client's step, and what it says after. */
const OFFERS = {
  'claude adapter': {
    connect: connectClaudeCode,
    later: 'Run `koala connect claude-code` to connect it.',
    passed: 'Claude Code loads the koalacode plugin from this checkout.',
    failed: 'It is not connected yet. Run `koala connect claude-code` to see why.',
  },
  'codex adapter': {
    connect: connectCodex,
    later: 'Run `koala connect codex` to set it up for this project.',
    passed: 'Codex is set up for this project.',
    failed: 'It is not fully set up yet. Run `koala connect codex` to see what to add by hand.',
  },
} as const;

/**
 * Offers `koala connect claude-code` or `koala connect codex` once the room is joined. `--connect`
 * answers yes. Without a terminal or the flag it is left as a step to do, and nothing changes.
 */
async function connectStep(
  context: Context,
  step: Step,
  offer: (typeof OFFERS)[keyof typeof OFFERS],
): Promise<{ step: Step; text?: string }> {
  if (!context.prompt.interactive && context.flags['connect'] !== true) return { step };
  const outcome = await offer.connect(context, { flag: 'connect' });
  const { later } = offer;
  if (!outcome.ok) {
    const { code, message, next } = outcome.error;
    return code === 'usage'
      ? { step: { ...step, reason: `It was not connected. ${later}` } }
      : { step: { ...step, result: 'failed', reason: `${message} ${next}` } };
  }
  if (!('value' in outcome)) return { step };
  const value = outcome.value as { connected?: unknown };
  if (value.connected === true) {
    return { step: { ...step, result: 'passed', reason: offer.passed }, text: outcome.text };
  }
  if (outcome.exit === undefined) {
    return { step: { ...step, reason: `You chose not to connect it. ${later}` } };
  }
  return { step: { ...step, result: 'failed', reason: offer.failed }, text: outcome.text };
}

export const joinCommand: Command = {
  name: 'join',
  summary: 'Join a room: koala join, which asks for the invite link, or koala join <invite-link>.',
  flags: {
    yes,
    connect: {
      type: 'boolean',
      description:
        'Also connect Claude Code, and set up Codex for this project, after joining, without asking.',
    },
  },
  maxArgs: 1,
  secretArgs: true,
  talksToRoom: true,
  peopleOnly: true,
  run: async (context) => {
    const { env, cwd, args, prompt, timeoutMs } = context;
    if (args[0] === undefined && !prompt.interactive) {
      return {
        ok: false,
        error: usageError(
          'No invite link was given, and there is no terminal to ask for it.',
          'Run `koala join` at a terminal, which asks for the link without showing it, or run `koala join <invite-link>`.',
        ),
      };
    }
    // Asked for, the link stays out of the process list and the shell history.
    const link = args[0] ?? (await prompt.secret('Invite link (not shown as you type): '))?.trim();
    const invite = link === undefined || link === '' ? undefined : parseInvite(link);
    if (!invite) {
      return {
        ok: false,
        error: usageError(
          link === undefined || link === ''
            ? 'No invite link was given.'
            : 'That is not an invite link.',
          'Run `koala join` and paste the whole link, which starts with https:// and has `/join#` in it. `koala join <invite-link>` also works.',
        ),
      };
    }
    const system: System = { env, platform: process.platform };
    const store = prepareConnection(cwd, system);
    if (!store.ok) return { ok: false, error: localError(store.code) };
    const current = loadConnection(cwd, system);

    const changes = [
      `Use the invite at ${invite.serverUrl}. It works once.`,
      ...describeStore(store.value),
      ...(current.ok
        ? [`This replaces your connection to "${current.value.room.name}" for this repository.`]
        : []),
      'Nothing in Claude Code or Codex is changed by joining.',
    ];
    const agreed = await prompt.confirm(
      'yes',
      `koala join will:\n${bullets(changes)}\nJoin the room?`,
    );
    if (!agreed.ok) return agreed;
    if (!agreed.value) return unchanged({ joined: false });

    const client = createClient({
      serverUrl: invite.serverUrl,
      token: '',
      client: 'cli',
      correlationId: randomUUID(),
      timeoutMs: timeoutMs ?? TIMEOUT_MS,
    });
    const reply = await client.call('POST /v1/join', { body: { inviteCode: invite.code } });
    if (!reply.ok) {
      // A server could repeat the code back.
      const hidden: typeof reply.error = JSON.parse(
        JSON.stringify(reply.error).replaceAll(invite.code, '[redacted]'),
      );
      return { ok: false, error: roomError(hidden) };
    }

    const body: unknown = reply.value;
    const invalid: Outcome = {
      ok: false,
      error: {
        ...localError('invalidInput'),
        message: "The server's answer was not in the expected format.",
        next: `Check that the server is up to date. ${SPENT}`,
      },
    };
    if (!isObject(body)) return invalid;
    const { room, member, token, expiresAt } = body;
    if (!isObject(room) || !isObject(member)) return invalid;
    const saved = saveConnection(
      cwd,
      {
        serverUrl: invite.serverUrl,
        // `saveConnection` checks each value and refuses what is not in the contract's shape.
        token: token as string,
        room: room as { id: string; name: string },
        member: member as { id: string; name: string },
        expiresAt: expiresAt as string | null,
      },
      system,
    );
    if (!saved.ok) {
      if (saved.code === 'invalidInput') return invalid;
      const error = localError(saved.code);
      return { ok: false, error: { ...error, next: `${error.next} ${SPENT}` } };
    }

    const role = /^[a-z-]{1,32}$/.test(String(member['role'])) ? String(member['role']) : 'unknown';
    const { tokenStore } = saved.value;
    const steps = remainingSteps(env);
    const shown: string[] = [];
    for (const [name, offer] of Object.entries(OFFERS)) {
      const at = steps.findIndex((s) => s.step === name && s.result === 'not_run');
      const found = steps[at];
      if (!found) continue;
      const connected = await connectStep(context, found, offer);
      steps[at] = connected.step;
      if (connected.text) shown.push(connected.text);
    }
    const left = steps.filter((s) => s.result !== 'passed');
    const where =
      tokenStore === 'file'
        ? `The token is in a file only you can read: ${store.value.tokenFile}`
        : 'The token is in your keychain.';
    return {
      ok: true,
      value: {
        joined: true,
        room: { id: room['id'], name: room['name'] },
        member: { id: member['id'], name: member['name'], role },
        tokenStore,
        changes,
        steps,
      },
      text: [
        `You joined "${String(room['name'])}" as ${String(member['name'])} (${role}).`,
        where,
        ...shown,
        `Not done:\n${bullets(left.map((s) => `${s.step}: ${s.result}. ${s.reason}`))}`,
      ].join('\n'),
    };
  },
};

const membership = 'Your server membership stays active until an owner runs `koala revoke`.';
const removedWorktrees =
  'Hook state remains for worktrees you already removed with `git worktree remove`.';
const hookFailure = (): Outcome => ({
  ok: false,
  error: {
    ...localError('configDirUnusable'),
    message: 'Could not clear this repository’s hook state.',
    next: 'Check your worktrees and hook folder permissions, then run `koala uninstall` again.',
  },
});

const incompleteCleanup = (): Outcome => ({
  ok: false,
  error: {
    ...localError('configDirUnusable'),
    exit: EXIT.refused,
    message: 'Removed the token and connection details, but could not clear all hook state.',
    next: 'The remaining files are named by hashes, so delete whole folders: close every Claude Code and Codex session, then delete ~/.koalacode/hooks/codex and ~/.claude/plugins/data/koala-koalacode (under CLAUDE_CONFIG_DIR instead of ~/.claude if it is set). That clears the hook state of every room on this computer, including events not sent yet.',
  },
});

export const uninstallCommand: Command = {
  name: 'uninstall',
  summary: 'Remove the room connection for this repository.',
  flags: { yes },
  talksToRoom: false,
  peopleOnly: true,
  run: async ({ env, cwd, prompt }) => {
    const system: System = { env, platform: process.platform };
    const current = loadConnection(cwd, system);
    const store = prepareConnection(cwd, system);
    if (!store.ok) return { ok: false, error: localError(store.code) };
    if (
      !current.ok &&
      current.code === 'notConnected' &&
      !existsSync(store.value.tokenFile) &&
      !findKeychain(system)?.load(store.value.account).ok
    ) {
      try {
        if (!hookState(cwd, env, store.value.account, false)) return unchanged({ removed: false });
      } catch {
        return hookFailure();
      }
    }
    const changes = describeStore(store.value);
    changes.push(
      'This repository’s hook state, including room salt, session IDs, connection hashes and queued unsent events.',
    );
    const agreed = await prompt.confirm(
      'yes',
      `koala uninstall will remove:\n${bullets(changes)}\n${removedWorktrees}\n${membership}\nRemove them?`,
    );
    if (!agreed.ok) return agreed;
    if (!agreed.value) return unchanged({ removed: false });
    const removed = removeConnection(cwd, system);
    if (!removed.ok) return { ok: false, error: localError(removed.code) };
    let cleared: boolean;
    try {
      cleared = hookState(cwd, env, store.value.account, true);
    } catch {
      return incompleteCleanup();
    }
    return {
      ok: true,
      value: { removed: removed.value.removed || cleared, notice: membership },
      text: `Removed this repository’s room token, details and hook state for current worktrees. ${membership} Claude Code and Codex integrations stay installed. To undo koala connect, follow the undo steps it printed.`,
    };
  },
};
