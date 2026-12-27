/**
 * KC-211. Whether an agent session is running `koala`, so requests can carry `Koala-Session`.
 *
 * Purity: pure.
 * Reads: only the environment it is given.
 */
import { HEADERS } from '@koalacode/core';

export type Session =
  { kind: 'person' } | { kind: 'agent'; client: 'claude-code'; sessionId: string };

/**
 * An agent whose session id cannot be used is a failure, never a person (api-v1, "Agents and the
 * `koala` command"). Only Claude Code is detected: its variables are in the platform notes.
 */
export function detectSession(
  env: NodeJS.ProcessEnv,
): { ok: true; value: Session } | { ok: false; code: 'sessionUnusable' } {
  const sessionId = env['CLAUDE_CODE_SESSION_ID'];
  if (sessionId === undefined && env['CLAUDECODE'] !== '1') {
    return { ok: true, value: { kind: 'person' } };
  }
  return sessionId !== undefined && /^[A-Za-z0-9_-]{1,64}$/.test(sessionId)
    ? { ok: true, value: { kind: 'agent', client: 'claude-code', sessionId } }
    : { ok: false, code: 'sessionUnusable' };
}

export function sessionHeaders(session: Session): Record<string, string> {
  return session.kind === 'agent' ? { [HEADERS.session]: session.sessionId } : {};
}
