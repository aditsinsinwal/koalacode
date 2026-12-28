/**
 * KC-211. KC-226. Issue #81. Whether an agent session is running `koala`, so requests can carry `Koala-Session`.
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
 * What a plugin's commands get from Codex (docs/platform/codex.md), the `CLAUDE_` names included.
 * Claude Code gives its plugin hooks the `CLAUDE_` ones too, next to its own markers above.
 */
const PLUGIN_MARKERS = [
  'PLUGIN_ROOT',
  'PLUGIN_DATA',
  'CLAUDE_PLUGIN_ROOT',
  'CLAUDE_PLUGIN_DATA',
] as const;

export type SessionFailure =
  /** A Claude Code session whose id cannot be used. A new session gets a new one. */
  | 'sessionUnusable'
  /** Codex, or a plugin hook with no session marker. Nothing here gives a usable session id. */
  | 'agentShell';

/**
 * An agent whose session id cannot be used is a failure, never a person (api-v1, "Agents and the
 * `koala` command"). The id must pass core's own id check, so an id that redaction would change is
 * refused here too.
 *
 * A Codex shell is always refused. The Codex variables come from an unverified lead
 * (docs/platform/codex.md), and no documented one gives the hook's session id, so neither is ever
 * sent as `Koala-Session`. A plugin hook with only the plugin variables is refused the same way: in
 * Codex it has nothing else. Their absence does not show that a person is typing: a shell with none
 * of these variables is taken for a person, and people-only commands rely on that.
 */
export function detectSession(
  env: NodeJS.ProcessEnv,
): { ok: true; value: Session } | { ok: false; code: SessionFailure } {
  const has = (names: readonly string[]) => names.some((name) => env[name] !== undefined);
  if (has(CODEX_MARKERS)) return { ok: false, code: 'agentShell' };
  if (!has(CLAUDE_MARKERS)) {
    return has(PLUGIN_MARKERS)
      ? { ok: false, code: 'agentShell' }
      : { ok: true, value: { kind: 'person' } };
  }
  const sessionId = env['CLAUDE_CODE_SESSION_ID'];
  return sessionId !== undefined && parseId('sessionId', sessionId).ok
    ? { ok: true, value: { kind: 'agent', client: 'claude-code', sessionId } }
    : { ok: false, code: 'sessionUnusable' };
}

export function sessionHeaders(session: Session): Record<string, string> {
  return session.kind === 'agent' ? { [HEADERS.session]: session.sessionId } : {};
}
