/**
 * KC-211. KC-226. Whether an agent session is running `koala`, so requests can carry `Koala-Session`.
 *
 * Purity: pure.
 * Reads: only the environment it is given.
 */
import { HEADERS, parseId } from '@koalacode/core';

export type Session =
  { kind: 'person' } | { kind: 'agent'; client: 'claude-code'; sessionId: string };

/**
 * Variables that only an agent's shell has (docs/platform/claude-code.md, docs/platform/codex.md).
 * Any value counts, an empty one too: the variable being there is the sign, not what it holds.
 */
const CLAUDE_MARKERS = [
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDECODE',
  'CLAUDE_CODE_CHILD_SESSION',
] as const;
const CODEX_MARKERS = ['CODEX_THREAD_ID', 'CODEX_SESSION_ID'] as const;

/**
 * An agent whose session id cannot be used is a failure, never a person (api-v1, "Agents and the
 * `koala` command"). The id must pass core's own id check, so an id that redaction would change is
 * refused here too.
 *
 * A Codex shell is always refused. The Codex variables come from an unverified lead
 * (docs/platform/codex.md), and no documented one gives the hook's session id, so neither is ever
 * sent as `Koala-Session`. Their absence does not show that a person is typing: a shell with none of
 * these variables is taken for a person, and people-only commands rely on that.
 */
export function detectSession(
  env: NodeJS.ProcessEnv,
): { ok: true; value: Session } | { ok: false; code: 'sessionUnusable' } {
  if (CODEX_MARKERS.some((name) => env[name] !== undefined)) {
    return { ok: false, code: 'sessionUnusable' };
  }
  if (!CLAUDE_MARKERS.some((name) => env[name] !== undefined)) {
    return { ok: true, value: { kind: 'person' } };
  }
  const sessionId = env['CLAUDE_CODE_SESSION_ID'];
  return sessionId !== undefined && parseId('sessionId', sessionId).ok
    ? { ok: true, value: { kind: 'agent', client: 'claude-code', sessionId } }
    : { ok: false, code: 'sessionUnusable' };
}

export function sessionHeaders(session: Session): Record<string, string> {
  return session.kind === 'agent' ? { [HEADERS.session]: session.sessionId } : {};
}
