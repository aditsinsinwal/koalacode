/**
 * KC-210. The MCP server: newline-delimited JSON-RPC over the streams it is given.
 *
 * Purity: I/O. Reads requests from `input`, writes only MCP messages to `output`, and calls the
 * room server through `koalacode/client`. It writes nothing to stderr.
 * Reads: `KOALA_CLIENT`, `CLAUDECODE` and `CLAUDE_CODE_SESSION_ID` from the `env` it is given.
 * The connection settings come from `connect`. It reads no files.
 *
 * It never acts as the person: every request to the room carries `Koala-Session`.
 */
import { StringDecoder } from 'node:string_decoder';
import {
  AGENT_CLIENTS,
  type AgentClient,
  ENDPOINTS,
  type Failure,
  type Id,
  LIMITS,
  parseId,
  ROLES,
  type Role,
  type StatusResponse,
} from '@koalacode/core';
import {
  type Client,
  type ClientError,
  type ClientOptions,
  type ClientResult,
  clientFailure,
  createClient,
} from 'koalacode/client';
import { block, MEMBER_TEXT, oneLine } from './render.ts';
import {
  type Args,
  checked,
  definition,
  SESSION_ARG,
  SUBAGENT_ARG,
  TOOLS,
  type Tool,
  validate,
} from './tools.ts';

export type ConnectionSettings = Pick<
  ClientOptions,
  'serverUrl' | 'token' | 'allowPlainHttp' | 'timeoutMs' | 'fetch'
>;
/** Loads this member's connection to the room. The caller of `runServer` provides it. */
export type Connect = () => Promise<ClientResult<ConnectionSettings>>;

export interface ServerOptions {
  connect: Connect;
  env: Readonly<Record<string, string | undefined>>;
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
}

/** Newest first. Later revisions have no handshake, and their clients fall back to this one. */
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
/** The largest budget a room can have, at the contract's 4 characters to a token. */
const BRIEF_CHARS = 4 * LIMITS.briefTokens.max;
/** How long `connect` may take before the call is answered without it. */
const CONNECT_MS = 10_000;
const ITEM_CHARS = 4_000;

interface Identity {
  client: AgentClient;
  sessionId: Id;
  subagentId: Id | undefined;
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: ClientError };

function identify(env: ServerOptions['env'], args: Args): Outcome<Identity> {
  const named = env['KOALA_CLIENT'];
  const inClaude = env['CLAUDECODE'] !== undefined || env['CLAUDE_CODE_SESSION_ID'] !== undefined;
  const client =
    named === undefined
      ? inClaude
        ? 'claude-code'
        : undefined
      : AGENT_CLIENTS.find((known) => known === named);
  if (client === undefined) {
    return clientFailure({
      code: 'invalidInput',
      params: { field: 'KOALA_CLIENT', problem: named === undefined ? 'missing' : 'not-allowed' },
    });
  }
  // A Codex process can inherit a Claude Code session id, which is not its own.
  const sessionId = Object.hasOwn(args, SESSION_ARG)
    ? args[SESSION_ARG]
    : client === 'claude-code'
      ? env['CLAUDE_CODE_SESSION_ID']
      : undefined;
  if (typeof sessionId !== 'string' || !parseId(SESSION_ARG, sessionId).ok) {
    return clientFailure({ code: 'principalUnresolved', params: { reason: 'unknown-session' } });
  }
  const subagentId = args[SUBAGENT_ARG];
  if (
    Object.hasOwn(args, SUBAGENT_ARG) &&
    (typeof subagentId !== 'string' || !parseId(SUBAGENT_ARG, subagentId).ok)
  ) {
    return clientFailure({ code: 'principalUnresolved', params: { reason: 'unknown-subagent' } });
  }
  return {
    ok: true,
    value: { client, sessionId, subagentId: subagentId as string | undefined },
  };
}

const allows = (tool: Tool, role: Role | undefined) => {
  const roles = ENDPOINTS[tool.endpoint].roles ?? [];
  // With no known role, offer only what every role may do.
  return role === undefined ? roles.includes('viewer') : roles.includes(role);
};

export async function runServer({ connect, env, input, output }: ServerOptions): Promise<void> {
  let lastRole: Role | undefined;
  /** The number of tools the client was last shown, if it has asked. */
  let listed: number | undefined;
  const offered = (role: Role | undefined) => TOOLS.filter((tool) => allows(tool, role));

  const send = (message: object) => {
    output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };

  /** `connect`, but it always answers, and within `CONNECT_MS`. */
  async function load(): Promise<ClientResult<ConnectionSettings>> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<ClientResult<ConnectionSettings>>((resolve) => {
      const params = { reason: 'timeout', failMode: null } as const;
      timer = setTimeout(
        () => resolve(clientFailure({ code: 'roomUnreachable', params })),
        CONNECT_MS,
      );
    });
    try {
      return await Promise.race([connect(), late]);
    } catch {
      // The cause is not shown, because it could hold the token.
      return clientFailure({ code: 'tokenInvalid', params: { reason: 'missing' } });
    } finally {
      clearTimeout(timer);
    }
  }

  /** A client for this session, and what the room says about its member. */
  async function open(
    args: Args,
  ): Promise<Outcome<{ client: Client; status: StatusResponse; identity: Identity; role: Role }>> {
    const identity = identify(env, args);
    if (!identity.ok) return identity;
    const settings = await load();
    if (!settings.ok) return settings;
    const client = checked(createClient({ ...settings.value, ...identity.value }));
    const status = await client.call('GET /v1/status');
    if (!status.ok) return status;
    const role = ROLES.find((known) => known === status.value.me.role);
    if (role === undefined) {
      // A role added after this version. We cannot tell what it may do.
      const params = {
        serverVersion: 'unknown',
        requestVersion: '1.0',
        upgrade: 'client',
      } as const;
      return clientFailure({ code: 'versionMismatch', params });
    }
    lastRole = role;
    return { ok: true, value: { client, status: status.value, identity: identity.value, role } };
  }

  async function runTool(tool: Tool, args: Args): Promise<Outcome<string>> {
    const refuse = (failure: Failure) => clientFailure(failure);
    const problem = validate(tool, args);
    if (problem) return refuse(problem);
    const opened = await open(args);
    if (!opened.ok) return opened;
    const { client, status, identity, role } = opened.value;
    if (listed !== undefined && offered(role).length !== listed) {
      listed = offered(role).length;
      send({ method: 'notifications/tools/list_changed' });
    }
    if (!allows(tool, role)) {
      const needs = [...(ENDPOINTS[tool.endpoint].roles ?? [])];
      return refuse({ code: 'roleDenied', params: { reason: 'role', role, needs } });
    }
    // Only Claude Code is known to make the member approve the exact text, which a handoff claims.
    if (tool.name === 'post_handoff' && identity.client !== 'claude-code') {
      return refuse({ code: 'roleDenied', params: { reason: 'person-only' } });
    }
    const ownArgs = Object.fromEntries(
      Object.entries(args).filter(([key]) => Object.hasOwn(tool.fields, key)),
    );
    // Before the write, so that nothing can go wrong between it and its report.
    const names = new Map(status.members.map((member) => [member.id, member.name]));
    const result = await tool.run(client, ownArgs, status);
    if (!result.ok) return result;
    if (Object.keys(result.value).length === 0) return { ok: true, value: 'Done.' };
    const max = tool.name === 'room_brief' ? BRIEF_CHARS : ITEM_CHARS;
    return { ok: true, value: block(result.value, names, max) };
  }

  async function callTool(tool: Tool, args: Args): Promise<object> {
    let outcome: Outcome<string>;
    try {
      outcome = await runTool(tool, args);
    } catch {
      // Only an answer in an unexpected shape gets here.
      outcome = clientFailure({
        code: 'roomUnreachable',
        params: { reason: 'server-error', failMode: null },
      });
    }
    if (outcome.ok) return { content: [{ type: 'text', text: outcome.value }] };
    const { code, message, next } = outcome.error;
    // The message can repeat names and globs that members chose, such as a claimed glob.
    const text = `${MEMBER_TEXT}${oneLine(message, 500)} (${oneLine(code, 40)})\nNext: ${oneLine(next, 500)}`;
    return { content: [{ type: 'text', text }], isError: true };
  }

  async function listTools(): Promise<object> {
    const opened = await open({}).catch(() => undefined);
    const tools = offered(opened?.ok ? opened.value.role : lastRole);
    listed = tools.length;
    return { tools: tools.map(definition) };
  }

  async function handle(line: string): Promise<void> {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return send({ id: null, error: { code: -32700, message: 'Parse error' } });
    }
    const invalidRequest = () =>
      send({ id: null, error: { code: -32600, message: 'Invalid request' } });
    if (typeof message !== 'object' || message === null || Array.isArray(message)) {
      return invalidRequest();
    }
    const { id, method, params } = message as { id?: unknown; method?: unknown; params?: unknown };
    // A notification has no id, and a response has no method. Neither gets an answer.
    if (id === undefined || method === undefined) return;
    if (typeof method !== 'string' || (typeof id !== 'string' && typeof id !== 'number')) {
      return invalidRequest();
    }
    const fields = (typeof params === 'object' && params !== null ? params : {}) as Args;
    const fail = (code: number, text: string) => send({ id, error: { code, message: text } });

    if (method === 'initialize') {
      const asked = fields['protocolVersion'];
      return send({
        id,
        result: {
          protocolVersion: PROTOCOLS.find((version) => version === asked) ?? PROTOCOLS[0],
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'koalacode', version: '0.0.0' },
        },
      });
    }
    if (method === 'ping') return send({ id, result: {} });
    if (method === 'tools/list') return send({ id, result: await listTools() });
    if (method === 'tools/call') {
      const tool = TOOLS.find((known) => known.name === fields['name']);
      if (!tool) return fail(-32602, 'Unknown tool');
      const args = fields['arguments'] ?? {};
      if (typeof args !== 'object' || Array.isArray(args)) return fail(-32602, 'Invalid params');
      return send({ id, result: await callTool(tool, args as Args) });
    }
    return fail(-32601, 'Method not found');
  }

  // A client that has gone away must not crash the process.
  output.on('error', () => {});
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  for await (const chunk of input) {
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) if (line.trim() !== '') await handle(line);
  }
}
