/** Issue #51. Pure data. Reads only the literal path checks below. */
import type { Mutant } from '../../scripts/kit/mutants.ts';

export const depthMutants: Mutant[] = [
  {
    id: 'shared.depth',
    gate: 'path depth',
    file: 'packages/adapter-shared/src/hook.ts',
    test: 'packages/adapter-codex/test/hooks.test.ts',
    search: 'length > LIMITS.pathParts',
    replacement: 'length > LIMITS.pathParts + 1',
    description: 'Send a 65-part path to the room.',
  },
  {
    id: 'shared.boundary',
    gate: 'path depth',
    file: 'packages/adapter-shared/src/hook.ts',
    test: 'packages/adapter-claude-code/test/gates.test.ts',
    search: 'length > LIMITS.pathParts',
    replacement: 'length >= LIMITS.pathParts',
    description: 'Refuse a valid 64-part path.',
  },
];
