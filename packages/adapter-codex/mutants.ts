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
  {
    id: 'codex.root-write',
    gate: 'write on the repository folder',
    file: 'packages/adapter-shared/src/hook.ts',
    test: 'packages/adapter-codex/test/hooks.test.ts',
    search: "if (what.action === 'write' && unnamed)",
    replacement: 'if (false)',
    description: 'Ask the room about a patch on the repository folder itself.',
  },
];
