/** Issue #51. Issue #81. Pure data. Reads only the literal path checks below. */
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

/** The check of a write on the repository folder, and the registration that must not come first. */
const rootCheck = [
  "  // A write names its files, or is all outside the repository (D-120, 3). One on the repository's",
  '  // own folder names neither, and the room would refuse it as bad input. Say why here instead.',
  '  const unnamed = what.paths === null || (what.paths.length === 0 && !what.outsideRepo);',
  "  if (what.action === 'write' && unnamed)",
  '    return deny(',
  "      'This would change the repository folder itself, not a file in it, so koalacode blocked it. Name the files to change instead.',",
  '    );',
  '',
].join('\n');
const registration = [
  "  const read = what.action === 'read';",
  '  const stopped = (error: ClientError) => {',
  '    const reason = reasonOf(error);',
  '    return reason ? offline(run, reason, read, allowed) : refuse(error);',
  '  };',
  '',
  '  if (!run.session()) {',
  '    const started = await run.register();',
  '    if (!started.ok) return stopped(started.error);',
  '  }',
  '  if (run.agentId && !run.registered(run.agentId)) {',
  '    const result = await run.registerSubagent(run.agentId);',
  '    if (!result.ok) {',
  '      const reason = reasonOf(result.error);',
  '      if (reason) return offline(run, reason, read, allowed);',
  '      const { message, next } = describeFailure({',
  "        code: 'principalUnresolved',",
  "        params: { reason: 'unknown-subagent' },",
  '      });',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal source text of hook.ts.
  '      return deny(`${message} ${next}`);',
  '    }',
  '  }',
  '',
].join('\n');

export const rootWriteMutants: Mutant[] = (['claude-code', 'codex'] as const).map((adapter) => ({
  id: `shared.root-after-register.${adapter}`,
  gate: 'write on the repository folder',
  file: 'packages/adapter-shared/src/hook.ts',
  test:
    adapter === 'codex'
      ? 'packages/adapter-codex/test/hooks.test.ts'
      : 'packages/adapter-claude-code/test/gates.test.ts',
  search: rootCheck + registration,
  replacement: registration + rootCheck,
  description:
    'Check a write on the repository folder only after registering, so an outage in an open room lets it through.',
}));
