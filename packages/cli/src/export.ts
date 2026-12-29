/**
 * KC-280. I/O through the saved connection, room client and a new private file.
 * Reads the output flag and whole-room export.
 */
import { lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Command } from './cli.ts';
import { createSend } from './client/http.ts';
import { createClient } from './client/index.ts';
import { loadConnection } from './config/index.ts';
import { EXIT, localError, printable, roomError, usageError } from './errors.ts';

function inRepository(dir: string): boolean {
  for (;;) {
    if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) return true;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

export const exportCommand: Command = {
  name: 'export',
  summary: 'Save the whole room, including private content, to a new file. Owners only.',
  talksToRoom: true,
  peopleOnly: true,
  flags: {
    out: {
      type: 'string',
      description: 'New file outside the repository (default koala-export.json).',
    },
  },
  async run({ cwd, env, flags, timeoutMs }) {
    const file = flags['out'] ?? 'koala-export.json';
    if (typeof file !== 'string' || !file)
      return { ok: false, error: usageError('Give --out a file name.') };
    const path = resolve(cwd, file);
    try {
      if (inRepository(dirname(path)) || inRepository(realpathSync(dirname(path))))
        return {
          ok: false,
          error: usageError(
            'The export contains private items and nudges that could be committed to git.',
            'Use --out with a path outside the repository.',
          ),
        };
    } catch {
      return {
        ok: false,
        error: usageError(
          'Cannot check the output folder.',
          'Use --out with a writable folder outside the repository.',
        ),
      };
    }
    const saved = loadConnection(cwd, { env, platform: process.platform });
    if (!saved.ok) return { ok: false, error: localError(saved.code) };
    const { serverUrl, token } = saved.value;
    const client = createClient({
      serverUrl,
      token,
      client: 'cli',
      timeoutMs: timeoutMs ?? 120_000,
      fetch: createSend(128 * 1024 * 1024),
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
      writeFileSync(path, `${JSON.stringify(result.value)}\n`, {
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
