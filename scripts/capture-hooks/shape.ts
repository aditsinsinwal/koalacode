/**
 * KC-202. Reduces a hook payload to its shape: key names and value types, plus a closed set of
 * derived facts. No value from the payload is copied into the result.
 *
 * Purity: pure. Never throws for JSON input. Hashing is supplied by the caller.
 * Reads: only its arguments.
 */
export const CLIENTS = ['claude-code', 'codex'] as const;
export const EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'StopFailure',
  'Interrupt',
  'SessionEnd',
] as const;

export type Client = (typeof CLIENTS)[number];
export type HookEvent = (typeof EVENTS)[number];

/** Claude Code's own tools (platform notes §5). Their field names are schema, not data. */
const BUILT_IN_TOOLS = [
  'Agent',
  'AskUserQuestion',
  'Bash',
  'CronCreate',
  'Edit',
  'EnterWorktree',
  'ExitPlanMode',
  'ExitWorktree',
  'Glob',
  'Grep',
  'LSP',
  'ListMcpResourcesTool',
  'Monitor',
  'NotebookEdit',
  'PowerShell',
  'Read',
  'ReadMcpResourceTool',
  'SendMessage',
  'Skill',
  'SubagentHandback',
  'TaskCreate',
  'TaskUpdate',
  'TodoWrite',
  'ToolSearch',
  'WebFetch',
  'WebSearch',
  'Workflow',
  'Write',
];
/** These return whatever a script or an MCP server chooses. */
const FREE_RESPONSE_TOOLS = ['ListMcpResourcesTool', 'ReadMcpResourceTool', 'Workflow'];
/** Documented objects and arrays of objects in hook input. */
const SCHEMA_FIELDS = [
  'attachments',
  'background_tasks',
  'context_window',
  'effort',
  'mcp_server',
  'session_crons',
];
const SOURCES = ['startup', 'resume', 'clear', 'compact', 'fork'];
const REASONS = ['clear', 'resume', 'logout', 'prompt_input_exit', 'other'];
const ID_FIELDS = ['session_id', 'agent_id', 'tool_use_id', 'tool_response.agentId'];
const PATH_FIELDS = [
  'cwd',
  'transcript_path',
  'agent_transcript_path',
  'scratchpad_dir',
  'tool_input.file_path',
  'tool_input.notebook_path',
  'tool_input.path',
  'tool_response.filePath',
];

const PLAIN_KEY = /^-?[A-Za-z][A-Za-z0-9_]{0,39}$/;
const API_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_DEPTH = 8;
const MAX_KEYS = 60;
const MAX_ITEMS = 100;
const MAX_ITEM_SHAPES = 5;

export type Shape = string | Shape[] | { [key: string]: Shape };

export interface Derived {
  eventNameMatches: boolean;
  /** Present only when true: `tool:<name>`, `source:<value>`, `reason:<value>`. */
  flags: Record<string, boolean>;
  idFits: Record<string, boolean>;
  tags: Record<string, string>;
  absolute: Record<string, boolean>;
  /** null when either side is unknown. */
  envSessionIdMatches: boolean | null;
}

export interface Options {
  tag: (value: string) => string | undefined;
  envSessionId: string | undefined;
}

export type Arguments =
  | { ok: true; value: { client: Client; event: HookEvent; outputDir: string } }
  | { ok: false; code: 'bad_arguments' };

export function parseArguments(args: readonly string[]): Arguments {
  const [client, event, outputDir] = args;
  const knownClient = CLIENTS.find((c) => c === client);
  const knownEvent = EVENTS.find((e) => e === event);
  if (args.length !== 3 || !knownClient || !knownEvent || !outputDir?.startsWith('/')) {
    return { ok: false, code: 'bad_arguments' };
  }
  return { ok: true, value: { client: knownClient, event: knownEvent, outputDir } };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether the keys of the object at this position are kept, and what that means below it. */
type Keys = 'root' | 'fields' | 'hidden';

function shapeOf(
  value: unknown,
  keys: Keys,
  childKeys: (key: string) => Keys,
  depth: number,
): Shape {
  if (value === null) return 'null';
  if (typeof value !== 'object') return typeof value;
  if (depth >= MAX_DEPTH) return 'truncated';
  if (Array.isArray(value)) {
    const shapes = new Map<string, Shape>();
    for (const item of value.slice(0, MAX_ITEMS)) {
      const shape = shapeOf(item, keys, childKeys, depth + 1);
      shapes.set(JSON.stringify(shape), shape);
      if (shapes.size === MAX_ITEM_SHAPES) break;
    }
    return [...shapes.values()];
  }
  let hidden = 0;
  const entries = Object.entries(value)
    .slice(0, MAX_KEYS)
    .map(([key, child]): [string, Shape] => {
      const kept = keys !== 'hidden' && PLAIN_KEY.test(key);
      if (!kept) hidden += 1;
      const below = kept ? childKeys(key) : 'hidden';
      return [kept ? key : `<key${hidden}>`, shapeOf(child, below, () => 'hidden', depth + 1)];
    });
  return Object.fromEntries(entries);
}

export function shapeRecord(
  client: Client,
  event: HookEvent,
  payload: unknown,
  options: Options,
): { shape: Shape; derived: Derived } {
  const root = isObject(payload) ? payload : {};
  const toolName = typeof root['tool_name'] === 'string' ? root['tool_name'] : '';
  // Codex's tools are not documented here, so none of their field names are trusted.
  const builtIn = client === 'claude-code' && BUILT_IN_TOOLS.includes(toolName);
  const rootChild = (key: string): Keys => {
    if (SCHEMA_FIELDS.includes(key)) return 'fields';
    if (key === 'tool_input') return builtIn ? 'fields' : 'hidden';
    if (key === 'tool_response') {
      return builtIn && !FREE_RESPONSE_TOOLS.includes(toolName) ? 'fields' : 'hidden';
    }
    return 'hidden';
  };

  const field = (path: string): unknown => {
    const [head = '', tail] = path.split('.');
    const value = root[head];
    if (tail === undefined) return value;
    return isObject(value) ? value[tail] : undefined;
  };

  const flags: Record<string, boolean> = {};
  if (BUILT_IN_TOOLS.includes(toolName)) flags[`tool:${toolName}`] = true;
  if (toolName.startsWith('mcp__')) flags['tool:mcp'] = true;
  if (toolName.startsWith('mcp__plugin_')) flags['tool:mcp_plugin'] = true;
  for (const source of SOURCES) if (root['source'] === source) flags[`source:${source}`] = true;
  for (const reason of REASONS) if (root['reason'] === reason) flags[`reason:${reason}`] = true;

  const idFits: Record<string, boolean> = {};
  const tags: Record<string, string> = {};
  for (const path of ID_FIELDS) {
    const value = field(path);
    if (typeof value !== 'string') continue;
    idFits[path] = API_ID.test(value);
    const tag = options.tag(value);
    if (tag !== undefined) tags[path] = tag;
  }

  const absolute: Record<string, boolean> = {};
  for (const path of PATH_FIELDS) {
    const value = field(path);
    if (typeof value === 'string') absolute[path] = /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(value);
  }

  const sessionId = root['session_id'];
  const comparable =
    client === 'claude-code' && typeof sessionId === 'string' && options.envSessionId !== undefined;

  return {
    shape: shapeOf(payload, 'root', rootChild, 0),
    derived: {
      eventNameMatches: root['hook_event_name'] === event,
      flags,
      idFits,
      tags,
      absolute,
      envSessionIdMatches: comparable ? sessionId === options.envSessionId : null,
    },
  };
}
