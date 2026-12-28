/** Issue #39. Issue #61. Pure data. Reads only literal id checks and the decisions request. */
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

export const decisionMutants: Mutant[] = [
  {
    id: 'mcp.decisions',
    gate: 'decision paging',
    file: 'packages/mcp/src/tools.ts',
    test: 'packages/mcp/test/server.test.ts',
    search: "client.call('GET /v1/decisions', { query: args })",
    replacement: "client.call('GET /v1/decisions')",
    description: 'Ignore the requested decision page.',
  },
];
