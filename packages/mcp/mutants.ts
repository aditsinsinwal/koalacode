/** Issue #39. Pure data. Reads only the literal decisions request. */
import type { Mutant } from '../../scripts/kit/mutants.ts';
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
