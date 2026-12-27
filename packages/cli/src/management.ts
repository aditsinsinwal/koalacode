/**
 * KC-233. Owner commands. I/O through the room client, prompt and export file.
 * Reads command arguments, server responses and destination metadata.
 */
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fchmodSync,
  linkSync,
  lstatSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Retention, RetentionSettings } from '@koalacode/core';
import { cancelled, command, result, success, usage, yes } from './room.ts';

export const members = command(
  { name: 'members', peopleOnly: true, summary: 'List room members and roles (owner).' },
  async ({ client }) => {
    const list = await result(client.call('GET /v1/members'));
    return success(
      list,
      list.items.map((m) => `${m.id}  ${m.name}  ${m.role}  ${m.state}`).join('\n') ||
        'No members.',
    );
  },
);

const duration = (r: Retention) => (r.keep === 'days' ? `${r.days} days` : 'until deleted');
const describe = (r: RetentionSettings) =>
  `Events: ${duration(r.events)}. Content: ${duration(r.content)}.`;

export const settings = command(
  {
    name: 'settings',
    peopleOnly: true,
    summary: 'Show settings or set retention [days|until-deleted] (owner).',
    flags: { yes },
    maxArgs: 2,
  },
  async ({ client, args: [key, value], prompt }) => {
    if (key !== undefined && key !== 'retention')
      return usage('Use `koala settings retention [days|until-deleted]`.');
    const current = await result(client.call('GET /v1/settings'));
    if (!key)
      return success(
        current,
        `${current.roomName} (${current.failMode})\n${describe(current.retention)}\nProtected paths: ${current.protectedPaths.join(', ')}\nBrief budget: ${current.briefTokenBudget}\nApproval policy: ${JSON.stringify(current.approvalPolicy, null, 2)}`,
      );
    if (value === undefined) return success(current.retention, describe(current.retention));
    if (value !== 'until-deleted' && (!/^[1-9]\d*$/.test(value) || Number(value) > 3650))
      return usage('Give 1 to 3650 days or until-deleted.');
    const events: Retention =
      value === 'until-deleted' ? { keep: value } : { keep: 'days', days: Number(value) };
    const retention = { ...current.retention, events };
    const answer = await prompt.confirm(
      'yes',
      `Change event retention from ${duration(current.retention.events)} to ${duration(events)}? Shortening it deletes older events at the next daily prune. Continue?`,
    );
    if (!answer.ok) return answer;
    if (!answer.value) return cancelled;
    const changed = await result(client.call('PATCH /v1/settings', { body: { retention } }));
    return success(changed, describe(changed.retention));
  },
);

function save(path: string, force: boolean, data: string) {
  const temp = join(dirname(path), `.koala-${randomUUID()}`);
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      fchmodSync(fd, 0o600);
      writeFileSync(fd, data);
    } finally {
      closeSync(fd);
    }
    if (force) {
      renameSync(temp, path);
      return;
    }
    linkSync(temp, path);
  } finally {
    if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
  }
}

export const exportRoom = command(
  {
    name: 'export',
    peopleOnly: true,
    summary: 'Save a private JSON export (owner).',
    flags: {
      out: { type: 'string', description: 'Destination file (default koala-export.json).' },
      force: { type: 'boolean', description: 'Replace an existing regular file.' },
    },
  },
  async ({ client, cwd, flags }) => {
    const file = String(flags['out'] ?? 'koala-export.json');
    const path = resolve(cwd, file);
    const force = flags['force'] === true;
    const data = await result(client.call('GET /v1/export'));
    try {
      const existing = lstatSync(path, { throwIfNoEntry: false });
      if (existing && !existing.isFile()) return usage('Choose a regular file for --out.');
      if (existing && !force)
        return usage(
          'The export file already exists.',
          'Choose another --out file or pass --force.',
        );
      save(path, force, `${JSON.stringify(data)}\n`);
    } catch {
      return usage('Could not write the export.', 'Choose a writable destination with --out.');
    }
    return success({ file }, `Saved the room export to ${file}.`);
  },
);
