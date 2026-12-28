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

/** KC-225. A break in the generated hook files or in their freshness check. */
function bundleChange(
  id: string,
  file: string,
  search: string,
  replacement: string,
  description: string,
): Mutant {
  return {
    id: `shared.bundle-${id}`,
    gate: 'generated hook freshness',
    file,
    test: 'packages/adapter-shared/test/bundle.test.ts',
    search,
    replacement,
    description,
  };
}

export const bundleMutants: Mutant[] = [
  bundleChange(
    'stale-codex',
    'packages/adapter-codex/bin/koalacode-codex-hook.mjs',
    'const lookupEnd = now() + 2000;',
    'const lookupEnd = now() + 20000;',
    'Commit a Codex hook file edited by hand.',
  ),
  bundleChange(
    'stale-claude',
    'packages/adapter-claude-code/plugin/hooks/koala-hook.mjs',
    'const STDIN_MS = 1_000;',
    'const STDIN_MS = 10_000;',
    'Commit a Claude Code hook file edited by hand.',
  ),
  bundleChange(
    'unbuilt-source',
    'packages/adapter-codex/src/lookup.ts',
    'const lookupEnd = now() + 2000;',
    'const lookupEnd = now() + 20000;',
    'Change a hook source without building again.',
  ),
  bundleChange(
    'never-stale',
    'packages/adapter-shared/src/bundle.ts',
    'return committed !== buildHook(entry, root);',
    'return false;',
    'Report every generated file as fresh.',
  ),
  bundleChange(
    'trailing-spaces',
    'packages/adapter-shared/src/bundle.ts',
    'kept.push(trimmed + own)',
    'kept.push(trimmed)',
    'Drop the spaces that end a line of a template literal.',
  ),
  bundleChange(
    'cycle',
    'packages/adapter-shared/src/bundle.ts',
    'if (visiting.has(file))',
    'if (false)',
    'Inline an import cycle instead of refusing it.',
  ),
];
