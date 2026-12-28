/** Issue #60. Pure data. Reads only literal lookup checks. */
import type { Mutant } from '../../scripts/kit/mutants.ts';

export const codexMutants: Mutant[] = (
  [
    ['room', 'index', 'lookup, toolPaths', 'lookup', 'Ignore patch targets.'],
    ['state', 'index', 'isAbsolute(options.stateDir)', 'true', 'Run without a state directory.'],
    ['remote', 'index', 'if (remote)', 'if (false)', 'Resolve remote files on this computer.'],
    ['deadline', 'lookup', 'lookupEnd - now()', '2000', 'Restart the budget at every lookup.'],
    [
      'git',
      'lookup',
      "!existsSync(join(findRoot(root), '.git'))",
      'true',
      'Ignore git failures inside a repository.',
    ],
  ] as const
).map(([id, module, search, replacement, description]) => ({
  id: `codex.${id}`,
  gate: 'room lookup',
  file: `packages/adapter-codex/src/${module}.ts`,
  test: 'packages/adapter-codex/test/hooks.test.ts',
  search,
  replacement,
  description,
}));
