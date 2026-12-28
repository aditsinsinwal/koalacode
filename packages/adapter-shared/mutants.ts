/**
 * Issue #51. Issue #81. Issue #131. Issue #132. Pure data. Reads only the literal path checks
 * below.
 */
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
  bundleChange(
    'local-path',
    'packages/adapter-shared/src/bundle.ts',
    'text.includes(absolute)',
    'false',
    'Write a hook file that names a local path.',
  ),
  bundleChange(
    'export-from-missing',
    'packages/adapter-shared/src/bundle.ts',
    'if (!from.exports.has(n.imported))',
    'if (false)',
    'Re-export a name the other module does not export.',
  ),
  bundleChange(
    'duplicate-export',
    'packages/adapter-shared/src/bundle.ts',
    'if (module.exports.has(name)) throw',
    'if (false) throw',
    'Let a module export one name twice.',
  ),
  bundleChange(
    'live-binding',
    'packages/adapter-shared/src/bundle.ts',
    "if (kinds[0] !== 'function' && kinds[0] !== 'class')",
    'if (false)',
    'Inline an exported let, whose later changes the bundle would not see.',
  ),
  bundleChange(
    'reassigned-function',
    'packages/adapter-shared/src/bundle.ts',
    'if (assigned.test(code))',
    'if (false)',
    'Inline an exported function that the module assigns to.',
  ),
  bundleChange(
    'many-declarators',
    'packages/adapter-shared/src/bundle.ts',
    "if (level === 0 && c === ',')",
    'if (false)',
    'Inline an exported const with two names, and lose the second.',
  ),
  bundleChange(
    'comment-import',
    'packages/adapter-shared/src/bundle.ts',
    'scan(file, text, codeOnly(file, text))',
    'scan(file, text, text)',
    'Read an import inside a comment as a real import.',
  ),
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

/** Issue #132. What an approval for a destructive command fits, and the mark on room text. */
export const approvalHashMutants: Mutant[] = [
  {
    id: 'shared.hash-worktree',
    gate: 'destructive approval per worktree',
    file: 'packages/adapter-shared/src/hook.ts',
    test: 'packages/adapter-claude-code/test/hooks.test.ts',
    search: 'const worktree = what.destructive === null ? null : run.root;',
    replacement: 'const worktree = null;',
    description: 'Let an approval for a destructive command fit it in another worktree.',
  },
  {
    id: 'shared.hash-portable',
    gate: 'destructive approval per worktree',
    file: 'packages/adapter-shared/src/hook.ts',
    test: 'packages/adapter-claude-code/test/hooks.test.ts',
    search: 'const worktree = what.destructive === null ? null : run.root;',
    replacement: 'const worktree = run.root;',
    description: 'Tie every call hash to where the clone is on disk.',
  },
  {
    id: 'shared.member-text',
    gate: 'member text marked',
    file: 'packages/adapter-shared/src/hook.ts',
    test: 'packages/adapter-claude-code/test/hooks.test.ts',
    search: 'marked(note)',
    replacement: 'note',
    description: 'Deny with room text that is not marked as information from members.',
  },
];

/** Issue #131. The hooks refuse the people-only `koala` commands, behind wrappers too. */
function peopleCheck(id: string, search: string, replacement: string, description: string): Mutant {
  return {
    id: `shared.people-only.${id}`,
    gate: 'hooks refuse people-only koala commands',
    file: 'packages/adapter-shared/src/classify.ts',
    test: 'packages/adapter-shared/test/people-only.test.ts',
    search,
    replacement,
    description,
  };
}
export const peopleOnlyMutants: Mutant[] = [
  ...(['claude-code', 'codex'] as const).map((adapter) => ({
    id: `shared.people-only.hook.${adapter}`,
    gate: 'hooks refuse people-only koala commands',
    file: 'packages/adapter-shared/src/hook.ts',
    test:
      adapter === 'codex'
        ? 'packages/adapter-codex/test/hooks.test.ts'
        : 'packages/adapter-claude-code/test/gates.test.ts',
    search: 'if (people !== null) return deny(peopleOnlyReason(people));',
    replacement: 'if (people === undefined) return deny(peopleOnlyReason(people));',
    description: `Let a ${adapter} agent run koala approve.`,
  })),
  peopleCheck(
    'wrappers',
    'if (KOALA.test(name) || KOALA_ENTRY.test(word)) {',
    'if (index === 0 && (KOALA.test(name) || KOALA_ENTRY.test(word))) {',
    'Miss koala behind env, command, exec or another wrapper.',
  ),
  peopleCheck(
    'runners',
    'quoted(line, powershell, tooDeep).forEach(inspect);',
    '',
    'Miss koala inside sh -c or bash -c.',
  ),
  peopleCheck(
    'flags',
    "args.find((arg) => !arg.startsWith('-'))",
    'args[0]',
    'Miss koala --json approve.',
  ),
  peopleCheck(
    'list',
    "  'approve',\n  'dashboard',",
    "  'dashboard',",
    'Leave approve off the people-only list.',
  ),
  peopleCheck(
    'unread',
    "return found ?? (unread && mentions ? '' : null);",
    'return found;',
    'Let a line nested too deep to read run koala.',
  ),
  peopleCheck(
    'long',
    "if (command.length > MAX_COMMAND_CHARS) return mentions ? '' : null;",
    '',
    'Let a line too long to read run koala.',
  ),
  peopleCheck(
    'tools',
    'if (!SHELL_TOOLS.includes(toolName) || typeof command',
    'if (typeof command',
    'Read the command field of a tool that runs no shell.',
  ),
  peopleCheck(
    'env-split',
    "RUNNERS.includes(name.toLowerCase()) || name === 'env')",
    'RUNNERS.includes(name.toLowerCase()))',
    'Let env -S run koala approve.',
  ),
  peopleCheck(
    'env-flag',
    "arg.replace(/^(-S|--split-string=)/, '')",
    'arg',
    'Let env -S with its string attached run koala approve.',
  ),
  peopleCheck(
    'version',
    '(koala|koalacode)(@[^@/\\\\\\s]*)?',
    '(koala|koalacode)',
    'Let npx koalacode@latest run koala approve.',
  ),
];
