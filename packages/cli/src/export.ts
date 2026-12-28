/**
 * KC-280. I/O through the saved connection, room client and a new private file.
 * Reads the output flag and whole-room export.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Command } from './cli.ts';
import { createClient } from './client/index.ts';
import { loadConnection } from './config/index.ts';
import { EXIT, localError, printable, roomError, usageError } from './errors.ts';

export const exportCommand: Command = {
  name: 'export',
  summary: 'Save the whole room, including private content, to a new file. Owners only.',
  talksToRoom: true,
  peopleOnly: true,
  flags: { out: { type: 'string', description: 'New file (default koala-export.json).' } },
  async run({ cwd, env, flags, timeoutMs }) {
    const file = flags['out'] ?? 'koala-export.json';
    if (typeof file !== 'string' || !file)
      return { ok: false, error: usageError('Give --out a file name.') };
    const saved = loadConnection(cwd, { env, platform: process.platform });
    if (!saved.ok) return { ok: false, error: localError(saved.code) };
    const { serverUrl, token } = saved.value;
    const client = createClient({
      serverUrl,
      token,
      client: 'cli',
      timeoutMs: timeoutMs ?? 10_000,
    });
    const result = await client.call('GET /v1/export');
    if (!result.ok) return { ok: false, error: roomError(result.error) };
    if (result.value.format !== 'koalacode-export-1')
      return {
        ok: false,
        error: usageError(
          'The room returned an unknown export format.',
          'Check the server version.',
        ),
      };
    try {
      writeFileSync(resolve(cwd, file), `${JSON.stringify(result.value)}\n`, {
        flag: 'wx',
        mode: 0o600,
      });
    } catch {
      return {
        ok: false,
        error: {
          code: 'exportFailed',
          params: {},
          exit: EXIT.refused,
          message: 'Could not save the room export.',
          next: 'Use --out with a new file in a writable folder outside the repository.',
        },
      };
    }
    return {
      ok: true,
      value: { file },
      text: `Saved the private room export to ${printable(file)}. Keep it out of git.`,
    };
  },
};
