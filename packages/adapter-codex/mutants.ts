import type { Mutant } from '../../scripts/kit/mutants.ts';

export const codexMutants: Mutant[] = [
  {
    id: 'codex.fallback',
    gate: 'redacted tool id',
    file: 'packages/adapter-codex/src/index.ts',
    test: 'packages/adapter-codex/test/hooks.test.ts',
    search: "typeof raw['tool_use_id'] !== 'string' || !raw['tool_use_id']",
    replacement: "!isId(raw['tool_use_id'])",
    description: 'Block a refused tool id before the shared fallback.',
  },
];
