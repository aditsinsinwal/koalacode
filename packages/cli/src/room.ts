/**
 * KC-233. I/O through the saved room connection and typed client.
 * Reads the command environment and koalacode config.
 */
import { randomUUID } from 'node:crypto';
import type { Page } from '@koalacode/core';
import type { Command, Context, Outcome } from './cli.ts';
import { type Client, type ClientError, type ClientResult, createClient } from './client/index.ts';
import { loadConnection } from './config/index.ts';
import { localError, roomError, usageError } from './errors.ts';

export const success = (value: unknown, text: string): Outcome => ({ ok: true, value, text });
export const usage = (message: string, next?: string): Outcome => ({
  ok: false,
  error: usageError(message, next),
});
export const cancelled = success({ changed: false }, 'Nothing was changed.');
export const yes = { type: 'boolean', description: 'Confirm without prompting.' } as const;

class Refusal {
  error: ClientError;
  constructor(error: ClientError) {
    this.error = error;
  }
}

export async function result<T>(request: Promise<ClientResult<T>>): Promise<T> {
  const reply = await request;
  if (!reply.ok) throw new Refusal(reply.error);
  return reply.value;
}

export async function pages<T>(
  read: (query: { cursor?: string }) => Promise<ClientResult<Page<T>>>,
) {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: Page<T> = await result(read(cursor === null ? {} : { cursor }));
    items.push(...page.items);
    cursor = page.nextCursor;
    if (cursor !== null) {
      if (seen.has(cursor)) throw new Error('Repeated cursor');
      seen.add(cursor);
    }
  } while (cursor !== null);
  return { items, nextCursor: null };
}

export interface Room extends Context {
  client: Client;
  memberId: string;
}
export function command(
  options: Omit<Command, 'talksToRoom' | 'run'>,
  run: (room: Room) => Promise<Outcome>,
): Command {
  return {
    ...options,
    talksToRoom: true,
    run: async (context) => {
      const { cwd, env, session } = context;
      const connection = loadConnection(cwd, { env, platform: process.platform });
      if (!connection.ok) return { ok: false, error: localError(connection.code) };
      const { serverUrl, token, member } = connection.value;
      const client = createClient({
        serverUrl,
        token,
        client: 'cli',
        sessionId: session?.kind === 'agent' ? session.sessionId : undefined,
        correlationId: randomUUID(),
        timeoutMs: 10000,
      });
      try {
        return await run({ ...context, client, memberId: member.id });
      } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        const error = roomError(e.error);
        if (
          error.code === 'notFound' &&
          'what' in e.error.params &&
          e.error.params.what === 'endpoint'
        ) {
          error.message = `This room server is too old for \`koala ${options.name}\`.`;
          error.next = 'Update the server.';
        }
        return { ok: false, error };
      }
    },
  };
}
