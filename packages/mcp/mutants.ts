/** Issue #61. Pure data. Reads only literal id checks. */
import type { Mutant } from '../../scripts/kit/mutants.ts';

export const mcpMutants: Mutant[] = (
  [
    ['session', 'server', 'parseId(SESSION_ARG, sessionId).ok'],
    ['subagent', 'server', 'parseId(SUBAGENT_ARG, subagentId).ok'],
    ['argument', 'tools', "parseId('id', value).ok"],
  ] as const
).map(([field, module, search]) => ({
  id: `mcp.${field}`,
  gate: 'redacted id',
  file: `packages/mcp/src/${module}.ts`,
  test: 'packages/mcp/test/server.test.ts',
  search,
  replacement: 'true',
  description: `Allow a redacted ${field} id.`,
}));
