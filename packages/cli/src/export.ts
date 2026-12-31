/**
 * KC-280, KC-296. I/O through the saved connection, room client and a new private file.
 * Reads the output flag and whole-room export.
 */
import { lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Command, Context, Outcome } from './cli.ts';
import { AnswerTooLarge, createSend } from './client/http.ts';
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

export const exportCommand = {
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
  async run(
    { cwd, env, flags, timeoutMs }: Context,
    maxBytes = 128 * 1024 * 1024,
  ): Promise<Outcome> {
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
    const send = createSend(maxBytes);
    let tooLarge = false;
    const client = createClient({
      serverUrl,
      token,
      client: 'cli',
      timeoutMs: timeoutMs ?? 120_000,
      fetch: (url, init) =>
        send(url, init).catch((error) => {
          tooLarge = error instanceof AnswerTooLarge;
          throw error;
        }),
    });
    const result = await client.call('GET /v1/export');
    if (tooLarge)
      return {
        ok: false,
        error: {
          code: 'exportTooLarge',
          params: {},
          exit: EXIT.refused,
          message: "The room's export is larger than 128 MiB. Nothing was written.",
          next: 'Ask the server operator to back up the room database securely.',
        },
      };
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
} satisfies Command;
