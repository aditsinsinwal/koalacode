/**
 * KC-223. Issue #88. Pure data. Reads only the literal hook changes below.
 */
import type { Mutant } from '../../scripts/kit/mutants.ts';

function change(
  id: string,
  gate: string,
  search: string,
  replacement: string,
  description: string,
): Mutant {
  return {
    id: `claude.${id}`,
    gate,
    search,
    replacement,
    description,
    file: 'packages/adapter-shared/src/hook.ts',
    test: 'packages/adapter-claude-code/test/gates.test.ts',
  };
}

export const claudeCodeMutants = [
  {
    ...change(
      'read',
      'redacted identity',
      'ID_PATTERN.test(id) && !isId(id)',
      'ID_PATTERN.test(id) && isId(id)',
      'Allow reads under a redacted identity.',
    ),
    file: 'packages/adapter-claude-code/src/hook.ts',
  },
  change(
    'id',
    'redacted id',
    "parseId('id', value).ok",
    "typeof value === 'string'",
    'Send a redacted call id. ',
  ),
  change(
    'link',
    'sub-agent linking',
    'run.agentId && !run.registered(run.agentId)',
    'run.agentId && run.registered(run.agentId)',
    'Skip the first registration of a child.',
  ),
  change(
    'deny',
    'deny',
    "reply.decision === 'allow'",
    "reply.decision === 'allow' || reply.decision === 'deny'",
    'Ignore an explicit denial.',
  ),
  change(
    'closed',
    'fail closed',
    "if (failMode === 'open' ||",
    "if (failMode === 'closed' || failMode === 'open' ||",
    'Let tools proceed when a closed room is unreachable.',
  ),
  change(
    'root',
    "sub-agent gated as its root's human",
    'client({ sessionId, subagentId: agentId })',
    'client({ sessionId: agentId ?? sessionId, subagentId: agentId })',
    'Use the sub-agent as its own root session.',
  ),
  change(
    'decide',
    'decide',
    'let verdict = await decide(run, request());',
    "let verdict: Verdict = 'allow';",
    'Skip the initial decision request.',
  ),
  change(
    'session',
    'session id',
    'client({ sessionId, subagentId: agentId })',
    'client({ subagentId: agentId })',
    'Omit the session id on room requests.',
  ),
  change(
    'root-write',
    'write on the repository folder',
    "if (what.action === 'write' && unnamed)",
    'if (false)',
    'Ask the room about a write on the repository folder itself.',
  ),
];
