/**
 * KC-226, KC-233. Pure data. Reads only the literal changes below, one per fresh copy.
 */
import type { Mutant } from '../../scripts/kit/mutants.ts';

const session = (id: string, search: string, replacement: string, description: string): Mutant => ({
  id: `cli.session.${id}`,
  gate: 'people-only commands refuse agent shells',
  file: 'packages/cli/src/session.ts',
  search,
  replacement,
  description,
  test: 'packages/cli/test/framework.test.ts',
});

export const sessionMutants = [
  session(
    'child-marker',
    "  'CLAUDE_CODE_CHILD_SESSION',\n] as const;",
    '] as const;',
    'a shell with only CLAUDE_CODE_CHILD_SESSION is taken for a person',
  ),
  session(
    'marker-value',
    'CLAUDE_MARKERS.some((name) => env[name] !== undefined)',
    "CLAUDE_MARKERS.some((name) => env[name] === '1' || name === 'CLAUDE_CODE_SESSION_ID' && env[name] !== undefined)",
    'only the value 1 counts as a Claude Code marker',
  ),
  session(
    'core-id',
    "parseId('sessionId', sessionId).ok",
    '/^[A-Za-z0-9_-]{1,64}$/.test(sessionId)',
    'a session id that redaction would change is sent',
  ),
];

/** KC-233: the everyday room commands. */
function change(
  module: string,
  gate: string,
  search: string,
  replacement: string,
  description: string,
): Mutant {
  return {
    id: `cli.${gate}`,
    gate,
    search,
    replacement,
    description,
    file: `packages/cli/src/${module}.ts`,
    test: `packages/cli/test/${module}.test.ts`,
  };
}
export const commandMutants = [
  change(
    'everyday',
    'people',
    '    peopleOnly,',
    '    peopleOnly: false,',
    'Allow agents to attempt approval decisions.',
  ),
  change(
    'everyday',
    'attribution',
    'context.session.sessionId',
    'undefined',
    'Drop the acting session.',
  ),
  change(
    'transfer',
    'confirmation',
    "action !== 'send' || !flags['confirm']",
    "action !== 'send'",
    'Share without confirmation.',
  ),
  change(
    'transfer',
    'recipient',
    'matches.length === 1 ? matches[0] : undefined',
    'matches[0] ?? status.value.me',
    'Guess a missing recipient.',
  ),
  change('transfer', 'client', "flags['client'] ?? null", 'null', 'Ignore the intended client.'),
  change('memory', 'goal', "action !== 'set'", 'false', 'Allow unknown goal writes.'),
  change('memory', 'decision', "action !== 'add'", 'false', 'Allow unknown decision writes.'),
  change('memory', 'state', 'next !== state', 'false', 'Drop invalid state from an edit.'),
  change('memory', 'empty', '!Object.keys(body).length', 'false', 'Send an empty update.'),
  change(
    'memory',
    'create',
    "action === 'add' && title === undefined && state === undefined",
    "action === 'add'",
    'Ignore unsupported create flags.',
  ),
  change(
    'transfer',
    'agent-handoff',
    "if (action === 'send' && session?.kind === 'agent') {",
    'if (false) {',
    'Let an agent send a handoff as confirmed by the member.',
  ),
  change(
    'everyday',
    'indent',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text the mutant changes
    'display(item, `${indent}  `).slice(indent.length + 2))',
    'display(item))',
    'Line later lines of a text up with the fields, so text can pass for a field.',
  ),
  change('everyday', 'escape-values', '.map(printable)', '', 'Print room values as they came.'),
  change(
    'everyday',
    'escape-labels',
    'printable(label)',
    'label',
    'Print room labels as they came.',
  ),
  change(
    'everyday',
    'wrap',
    'text: context.columns ? wrap(text, context.columns) : text,',
    'text,',
    'long lines reach the terminal unbroken, so it breaks them at column 0',
  ),
  change(
    'everyday',
    'wrap-indent',
    "const indent = ' '.repeat(",
    "const indent = ''.repeat(",
    'broken lines continue at column 0',
  ),
  change(
    'everyday',
    'wrap-cells',
    "const cells = character > '~' ? 2 : 1;",
    'const cells = 1;',
    'wide characters count as one cell, so lines pass the edge',
  ),
  change(
    'everyday',
    'wrap-depth',
    '+ 4, columns - 2',
    '+ 0, columns - 2',
    'broken lines continue at the depth of their field, so room text passes for a field',
  ),
  {
    id: 'cli.wrap-width',
    gate: 'wrap-width',
    file: 'packages/cli/src/main.ts',
    search:
      'columns: process.stdout.isTTY\n    ? process.stdout.columns\n    : process.stderr.isTTY\n      ? process.stderr.columns\n      : undefined,',
    replacement: 'columns: undefined,',
    description: 'the executable passes no width, so nothing is wrapped in a real terminal',
    test: 'packages/cli/test/everyday.test.ts',
  },
  {
    id: 'cli.wrap-pager',
    gate: 'wrap-pager',
    file: 'packages/cli/src/main.ts',
    search: '? process.stderr.columns',
    replacement: '? undefined',
    description: 'output piped to a pager is not wrapped',
    test: 'packages/cli/test/everyday.test.ts',
  },
];
