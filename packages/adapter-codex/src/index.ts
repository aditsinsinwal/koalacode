/**
 * KC-221. Local Codex hooks.
 * Purity: I/O through the shared adapter.
 * Reads: hook fields, repository metadata, local paths unless the target is remote and hook state.
 */
import { existsSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import {
  answer,
  BLOCKED,
  type Deps,
  deny,
  dispatch,
  fileName,
  findRoom,
  gate,
  type HookResult,
  identified,
  isId,
  isObject,
  offline,
  placer,
  type Run,
  reasonOf,
  refuse,
  report,
  sessionEnd,
  sessionStart,
  silent,
  toolCall,
  toolDone,
  toolPath,
  userPrompt,
} from '@koalacode/adapter-shared';
import { describeFailure } from '@koalacode/core';
import { describeTool, outcome, own, runsCli } from './tools.ts';

export type { Deps, HookResult };

function validate(event: string, run: Run) {
  const { raw, agentId } = run;
  if (raw['hook_event_name'] !== event || !run.cwd.trim()) throw new Error('event');
  if (event === 'SessionStart' || event === 'SessionEnd') {
    if (agentId !== undefined) throw new Error('root');
    return;
  }
  if (typeof raw['turn_id'] !== 'string' || !raw['turn_id']) throw new Error('turn');
  if ((event === 'Stop' || event === 'Interrupt') && agentId) throw new Error('root');
  if (event.startsWith('Subagent') && !agentId) throw new Error('child');
  if (event === 'UserPromptSubmit' && typeof raw['prompt'] !== 'string') throw new Error('prompt');
  if (['PreToolUse', 'PostToolUse', 'PermissionRequest'].includes(event)) {
    const { tool_name: name, tool_input: input } = raw;
    if (typeof name !== 'string' || !name.trim() || /[\p{C}/\\]/u.test(name) || !isObject(input))
      throw new Error('tool');
    if (
      event !== 'PermissionRequest' &&
      (typeof raw['tool_use_id'] !== 'string' || !raw['tool_use_id'])
    )
      throw new Error('id');
    if (event !== 'PermissionRequest' && name === 'Bash' && typeof input['command'] !== 'string')
      throw new Error('command');
  }
}

function placement(run: Run) {
  const local = placer(run.root, run.cwd);
  if (run.raw['tool_target_is_remote'] !== true) return local;
  const folder = local('.', true);
  return (path: string) => {
    if (folder === null) return null;
    const inside = relative(run.root, resolve(run.root, folder, path));
    return inside === '..' ||
      inside.startsWith('../') ||
      isAbsolute(inside) ||
      inside.includes('\\')
      ? null
      : inside;
  };
}

async function permission(run: Run) {
  const status = await run.me().call('GET /v1/status');
  if (status.ok) return silent();
  const block = (message: string) =>
    answer('PermissionRequest', { decision: { behavior: 'deny', message } });
  const reason = reasonOf(status.error);
  if (!reason) return refuse(status.error, block);
  if (!run.knownMode()) return silent();
  const { tool_input: input, tool_name: name } = run.raw;
  const read =
    typeof name === 'string' &&
    isObject(input) &&
    name !== 'apply_patch' &&
    describeTool(name, input, placement(run)).action === 'read';
  return offline(run, reason, read, silent, block);
}

async function pre(deps: Deps, run: Run) {
  const call = toolCall(deps, run);
  const { toolName, input } = call;
  if (toolName === 'Bash' && typeof input['command'] === 'string' && runsCli(input['command'])) {
    return deny(
      'The koala command cannot identify this agent. Use room_status or the corresponding koalacode MCP tool.',
    );
  }
  const allowed = toolName.startsWith(own) ? () => identified(run, input) : silent;
  const what = describeTool(toolName, input, placement(run));
  if (run.agentId && !run.registered(run.agentId)) {
    const session = run.session() ? undefined : await run.register();
    const result = session && !session.ok ? session : await run.registerSubagent(run.agentId);
    if (!result.ok) {
      const reason = reasonOf(result.error);
      if (reason) return offline(run, reason, what.action === 'read', allowed);
      const { message, next } = describeFailure({
        code: 'principalUnresolved',
        params: { reason: 'unknown-subagent' },
      });
      return deny(`${message} ${next}`);
    }
  }
  return gate(run, call, what, allowed);
}

async function stops(deps: Deps, run: Run, event: string) {
  const { store, shared, agentId } = run;
  const turn = run.correlationId();
  const children = join(shared, 'stops');
  const pending = join(shared, 'turn');
  const end = event === 'SessionEnd';
  const remember = (key: string) => {
    store.write(
      {
        clientEventId: deps.randomId(),
        correlationId: turn,
        model: run.model(),
        subagentId: agentId ?? null,
        at: deps.now(),
      },
      key,
    );
  };
  const finish = async (key: string) => {
    const saved = store.read(key);
    if (!saved) return;
    const { clientEventId, correlationId, model, subagentId } = saved;
    if (
      !isId(clientEventId) ||
      !isId(correlationId) ||
      typeof model !== 'string' ||
      (subagentId !== null && !isId(subagentId))
    )
      return;
    const original = { clientEventId, correlationId, model, subagentId };
    if (subagentId === null) await report(deps, run, { kind: 'turn.ended', data: {} }, original);
    else
      await report(
        deps,
        run,
        { kind: 'subagent.ended', data: { sessionId: run.sessionId, subagentId } },
        original,
      );
    if (store.read(key)?.['clientEventId'] === clientEventId) store.remove(key);
  };
  if (agentId) {
    const key = join(children, fileName(agentId));
    if (event === 'SubagentStop' && run.registered(agentId)) remember(key);
    else store.remove(key);
    return;
  }
  if (!turn && !end) return;
  if (end || store.read(pending)?.['correlationId'] !== turn) await finish(pending);
  else store.remove(pending);
  for (const name of store.list(children)) {
    const key = join(children, name);
    if (end || store.read(key)?.['correlationId'] !== turn) await finish(key);
  }
  if (event === 'Stop') remember(pending);
  if (event === 'Interrupt') await report(deps, run, { kind: 'turn.ended', data: {} });
}

async function handle(event: string, deps: Deps, run: Run): Promise<HookResult> {
  validate(event, run);
  if (event === 'PermissionRequest') {
    if (run.agentId) run.store.remove(run.shared, 'stops', fileName(run.agentId));
    else if (run.store.read(run.shared, 'turn')?.['correlationId'] === run.correlationId())
      run.store.remove(run.shared, 'turn');
    return permission(run);
  }
  await stops(deps, run, event);
  switch (event) {
    case 'SessionStart':
      return sessionStart(run);
    case 'UserPromptSubmit':
      return userPrompt(deps, run);
    case 'PreToolUse':
      return pre(deps, run);
    case 'PostToolUse': {
      const { toolName, input } = toolCall(deps, run);
      const kind = outcome(toolName, run.raw['tool_response']);
      if (kind)
        return toolDone(deps, run, kind, describeTool(toolName, input, placement(run)).paths);
      break;
    }
    case 'SubagentStart':
      if (run.agentId && (run.session() || (await run.register()).ok))
        await run.registerSubagent(run.agentId);
      break;
    case 'SessionEnd':
      return sessionEnd(run);
  }
  return silent();
}

function toolPaths(name: string, input: Record<string, unknown>, remote: boolean) {
  if (remote) return [];
  if (name === 'apply_patch') return describeTool(name, input, (path) => path).paths ?? [];
  const path = toolPath(name, input);
  return path === undefined ? [] : [path];
}

export function runHook(event: string, stdinText: string, deps: Deps): Promise<HookResult> {
  let mixed = false;
  const inspectTargets = (roots: string[]) => {
    const repos = new Set(roots.filter((root) => existsSync(join(root, '.git'))));
    mixed = repos.size > 1;
  };
  const crashed = () => (event === 'PreToolUse' ? BLOCKED : silent());
  return dispatch(
    event,
    stdinText,
    deps,
    'codex',
    async (kind, options, run) => {
      if (mixed && kind === 'PreToolUse')
        return deny('Split the patch into one patch per repository.');
      return isAbsolute(options.stateDir) ? handle(kind, options, run) : crashed();
    },
    crashed,
    (text, lookup) => findRoom(text, undefined, process.cwd(), lookup, toolPaths, inspectTargets),
  );
}
