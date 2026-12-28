/** KC-233. Pure catalogue. Reads only the literal changes below. */
import type { Mutant } from '../../scripts/kit/mutants.ts';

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
];
