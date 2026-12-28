/**
 * KC-203. KC-250. Reads what a step produced and compares it with what the scenario expects.
 *
 * Purity: pure. Never throws.
 * Reads: only its arguments.
 */
import type { RoomEvent } from '@koalacode/core';
import type { Decision, ExpectedEvent } from './scenario.ts';

export interface HookOutput {
  /** `null` when the process was killed, for example on a timeout. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export type HookReading = { ok: true; value: Decision } | { ok: false; code: 'hookError' };

const hookError: HookReading = { ok: false, code: 'hookError' };

/**
 * A Claude Code hook (platform notes §3 and §4). A crash lets the tool call through there, but in a
 * scenario it is an error and never an `allow`. koalacode must not answer `allow` itself, which
 * would skip the member's own permission prompt.
 */
export function readClaudeCodeHook({ exitCode, stdout }: HookOutput): HookReading {
  if (exitCode === 2) return { ok: true, value: 'deny' };
  if (exitCode !== 0) return hookError;
  if (stdout.trim() === '') return { ok: true, value: 'allow' };
  let output: unknown;
  try {
    output = JSON.parse(stdout);
  } catch {
    return hookError;
  }
  if (!isRecord(output) || 'continue' in output || 'decision' in output) return hookError;
  const specific = output['hookSpecificOutput'];
  if (specific === undefined) return { ok: true, value: 'allow' };
  if (!isRecord(specific)) return hookError;
  const permission = specific['permissionDecision'];
  if (permission === undefined) return { ok: true, value: 'allow' };
  return permission === 'deny' ? { ok: true, value: 'deny' } : hookError;
}

/**
 * KC-250. A Codex hook (docs/platform/codex.md). As for Claude Code, a crash is an error and never an
 * `allow`. koalacode answers `allow` itself only for its own MCP tools, where it also rewrites the
 * input, so an `allow` without `updatedInput` is an error too.
 */
export function readCodexHook({ exitCode, stdout }: HookOutput): HookReading {
  if (exitCode === 2) return { ok: true, value: 'deny' };
  if (exitCode !== 0) return hookError;
  if (stdout.trim() === '') return { ok: true, value: 'allow' };
  let output: unknown;
  try {
    output = JSON.parse(stdout);
  } catch {
    return hookError;
  }
  if (!isRecord(output) || 'continue' in output) return hookError;
  if ('decision' in output) {
    return output['decision'] === 'block' ? { ok: true, value: 'deny' } : hookError;
  }
  const specific = output['hookSpecificOutput'];
  if (specific === undefined) return { ok: true, value: 'allow' };
  if (!isRecord(specific)) return hookError;
  const asked = specific['decision'];
  if (isRecord(asked))
    return asked['behavior'] === 'deny' ? { ok: true, value: 'deny' } : hookError;
  const permission = specific['permissionDecision'];
  if (permission === undefined) return { ok: true, value: 'allow' };
  if (permission === 'deny') return { ok: true, value: 'deny' };
  return permission === 'allow' && isRecord(specific['updatedInput'])
    ? { ok: true, value: 'allow' }
    : hookError;
}

/**
 * KC-250. What an MCP `tools/call` result says. A refusal ends its first line with the code in
 * brackets (packages/mcp, `callTool`).
 */
export function readMcpResult(
  result: unknown,
):
  | { ok: true; value: { decision: Decision; code: string | null; text: string } }
  | { ok: false; code: 'hookError' } {
  if (!isRecord(result) || !Array.isArray(result['content']))
    return { ok: false, code: 'hookError' };
  const parts = result['content'].map((part) =>
    isRecord(part) && typeof part['text'] === 'string' ? part['text'] : undefined,
  );
  if (parts.length === 0 || parts.some((part) => part === undefined)) {
    return { ok: false, code: 'hookError' };
  }
  const text = parts.join('\n');
  if (result['isError'] !== true)
    return { ok: true, value: { decision: 'allow', code: null, text } };
  const code = /\(([A-Za-z]+)\)\nNext: /.exec(text)?.[1];
  return code === undefined
    ? { ok: false, code: 'hookError' }
    : { ok: true, value: { decision: 'deny', code, text } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The first difference, in words, or `null` when the events are as expected. */
export function diffEvents(
  expected: readonly ExpectedEvent[],
  actual: readonly RoomEvent[],
  memberIds: Readonly<Record<string, string>>,
): string | null {
  if (expected.length !== actual.length) {
    const kinds = actual.map((e) => e.kind).join(', ');
    return `expected ${expected.length} events, got ${actual.length} (${kinds})`;
  }
  const resolve = (principal: string) => {
    if (!principal.startsWith('human:')) return principal;
    const name = principal.slice('human:'.length);
    return Object.hasOwn(memberIds, name) ? `human:${memberIds[name]}` : undefined;
  };
  for (const [i, want] of expected.entries()) {
    const got = actual[i] as RoomEvent;
    const differs = (field: string, a: unknown, b: unknown) =>
      `event ${i} ${field}: expected ${JSON.stringify(a)}, got ${JSON.stringify(b)}`;
    if (got.kind !== want.kind) return differs('kind', want.kind, got.kind);
    for (const field of ['actor_id', 'on_behalf_of'] as const) {
      const id = resolve(want[field]);
      if (id === undefined) return `event ${i} ${field}: no member id for ${want[field]}`;
      if (got[field] !== id) return differs(field, id, got[field]);
    }
    const data = got.data as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(want.data ?? {})) {
      const found = Object.hasOwn(data, key) ? data[key] : undefined;
      if (found !== value) return differs(`data.${key}`, value, found);
    }
  }
  return null;
}
