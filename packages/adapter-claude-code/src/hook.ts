/**
 * KC-220, KC-221. Claude Code hook handlers.
 * Purity: I/O through the shared room adapter.
 * Reads: hook payload, repository metadata and adapter state. The repository is the room's, as
 * `findRoom` places it from the file, the working folder and `CLAUDE_PROJECT_DIR`.
 */
import {
  BLOCKED,
  classify,
  type Deps,
  dispatch,
  findRoom,
  gate,
  type HookResult,
  isId,
  isObject,
  isReadTool,
  offline,
  ownTool,
  placer,
  type Run,
  report,
  sessionEnd,
  sessionStart,
  silent,
  toolCall,
  toolDone,
  userPrompt,
} from '@koalacode/adapter-shared';
import { ID_PATTERN } from 'koalacode/client';

export type { Deps, HookResult };

/** koalacode's own MCP tools. The plugin and its server are both named `koala`. */
const OWN_TOOLS = 'mcp__plugin_koala_koala__';

async function preToolUse(deps: Deps, run: Run): Promise<HookResult> {
  const { toolName, input, callId } = toolCall(deps, run);
  if (toolName.startsWith(OWN_TOOLS)) return ownTool(run, input);
  const what = classify(toolName, input, placer(run.root, run.cwd));
  return gate(run, { toolName, input, callId }, what, silent);
}
async function handle(event: string, deps: Deps, run: Run): Promise<HookResult> {
  // With no connection there is nothing to ask: the room's fail mode decides.
  if (!run.connected && event === 'PreToolUse') {
    const { toolName, input, callId: _ } = toolCall(deps, run);
    if (!toolName.startsWith(OWN_TOOLS)) {
      const reason = run.connectionCode === 'timeout' ? 'timeout' : 'no-connection';
      const what = classify(toolName, input, placer(run.root, run.cwd));
      return offline(run, reason, what.action === 'read');
    }
  }
  switch (event) {
    case 'SessionStart':
      return sessionStart(run);
    case 'UserPromptSubmit':
      return userPrompt(deps, run);
    case 'PreToolUse':
      return preToolUse(deps, run);
    case 'PostToolUse':
      return toolDone(deps, run, 'tool.completed');
    case 'PostToolUseFailure':
      return toolDone(deps, run, 'tool.failed');
    case 'SubagentStart':
      if (run.agentId === undefined) return silent();
      if (!run.session()) await run.register();
      await run.registerSubagent(run.agentId);
      return silent();
    case 'SubagentStop':
      if (run.agentId !== undefined && run.registered(run.agentId)) {
        const data = { sessionId: run.sessionId, subagentId: run.agentId };
        await report(deps, run, { kind: 'subagent.ended', data });
      }
      return silent();
    case 'Stop':
      await report(deps, run, { kind: 'turn.ended', data: {} });
      return silent();
    case 'SessionEnd':
      return sessionEnd(run);
    default:
      return silent();
  }
}

/** Whether a failed `PreToolUse` was for a read, as far as the text can still say. */
function wasRead(stdinText: string): boolean {
  try {
    const raw: unknown = JSON.parse(stdinText);
    if (!isObject(raw)) return false;
    for (const id of [raw['session_id'], raw['agent_id']]) {
      if (typeof id === 'string' && ID_PATTERN.test(id) && !isId(id)) return false;
    }
    return typeof raw['tool_name'] === 'string' && isReadTool(raw['tool_name']);
  } catch {
    return false;
  }
}

/** What a hook answers when it cannot do its work: only a read goes ahead. */
export const crashed = (event: string, stdinText: string): HookResult =>
  event === 'PreToolUse' && !wasRead(stdinText) ? BLOCKED : silent();

export async function runHook(event: string, stdinText: string, deps: Deps): Promise<HookResult> {
  return dispatch(
    event,
    stdinText,
    deps,
    'claude-code',
    handle,
    () => crashed(event, stdinText),
    (text, lookup) => findRoom(text, deps.env['CLAUDE_PROJECT_DIR'], process.cwd(), lookup),
  );
}
