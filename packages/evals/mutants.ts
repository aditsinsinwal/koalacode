/**
 * KC-250 and KC-251. Pure data. Reads nothing.
 *
 * KC-250: the room's gates, broken one at a time, each against the scenario that shows it from the
 * outside: through the hooks, `koala`, the MCP server and the API of a live room.
 *
 * KC-251: breaks of the room's visibility filters and redaction that the canary probes must catch,
 * each through the surface that reads it: the API, the MCP server, the CLI, the dashboard and the
 * hooks.
 */
import type { Mutant } from '../../scripts/kit/mutants.ts';

function gate(
  id: string,
  name: string,
  module: string,
  search: string,
  replacement: string,
  description: string,
  scenario: string,
): Mutant {
  return {
    id: `evals.${id}`,
    gate: name,
    file: `packages/core/src/${module}.ts`,
    search,
    replacement,
    description,
    test: `packages/evals/test/gates/${scenario}.ts`,
  };
}

const channel = 'channel filter on each read path';

export const scenarioMutants: Mutant[] = [
  gate(
    'viewer',
    'viewer edit',
    'decide',
    'if (!role.ok) return refuse(role);',
    '',
    'Let a viewer change files.',
    'viewer-edits',
  ),
  gate(
    'no-lease',
    'no lease',
    'arbiter',
    "if (unclaimed.length > 0) return refuse('leaseRequired', { paths: unclaimed });",
    '',
    'Let a write through on paths nobody claimed.',
    'lease-race',
  ),
  gate(
    'conflict',
    'lease conflict',
    'arbiter',
    'if (conflict !== null) return conflict;\n  return covering === undefined',
    'return covering === undefined',
    "Let a write through on another member's lease.",
    'lease-race',
  ),
  gate(
    'stale-fence',
    'stale fence',
    'arbiter',
    'if (stale !== undefined) {',
    'if (false) {',
    'Ignore a fence from a lease that has ended.',
    'stale-fence',
  ),
  gate(
    'protected',
    'protected path',
    'decide',
    "const guarded = action === 'read' ? [] : protectedPaths(paths ?? [], protectedGlobs);",
    'const guarded: string[] = [];',
    'Treat no path as protected.',
    'subagent-acts-for-its-human',
  ),
  gate(
    'approval',
    'approval required',
    'decide',
    'if (destructive !== null) {',
    'if (false) {',
    'Let a destructive call through without an approval.',
    'approval-round-trip',
  ),
  gate(
    'own-approval',
    'self-approval',
    'policy',
    'if (approval.onBehalfOf === principal) {',
    'if (false) {',
    'Let a member decide their own request in a room with others.',
    'approval-round-trip',
  ),
  gate(
    'sole',
    'self-approval',
    'policy',
    'const alone = active.length === 1 && ',
    'const alone = false && ',
    'Refuse the only member their own approval.',
    'sole-human-self-approval',
  ),
  gate(
    'root',
    "sub-agent gated as its root's human",
    'resolve',
    '{ principal, onBehalfOf, memberId, sessionId }',
    '{ principal, onBehalfOf: subagentId === null ? onBehalfOf : principal, memberId, sessionId }',
    'Attribute a sub-agent to itself.',
    'subagent-acts-for-its-human',
  ),
  gate(
    'handoffs',
    channel,
    'visible',
    'return canSee(handoff.channel, handoff.onBehalfOf, handoff.to.memberId, viewer);',
    'return true;',
    'Show every private handoff to every member.',
    'canary-leakage',
  ),
  {
    // The server keeps nudges to their sender and addressee itself and never calls core's canSeeNudge.
    id: 'evals.nudges',
    gate: channel,
    file: 'packages/server/src/routes/handoffs.ts',
    search: 'isTo(nudge) || nudge.onBehalfOf',
    replacement: 'true || nudge.onBehalfOf',
    description: 'Show every private nudge to every member.',
    test: 'packages/evals/test/gates/canary-leakage.ts',
  },
  gate(
    'events',
    channel,
    'visible',
    'return canSee(channel, event.on_behalf_of, addresseeOf(event), viewer);',
    'return true;',
    'Show every private event to every member.',
    'canary-leakage',
  ),
];

const RECORD = 'packages/server/src/record.ts';
const HANDOFFS = 'packages/server/src/routes/handoffs.ts';
const BRIEF = 'packages/server/src/routes/brief.ts';
const VISIBLE = 'packages/core/src/visible.ts';
const RULES = 'packages/server/src/rules.ts';

const LOG = ['if (isVisible(event, member)) yield event;', 'yield event;'] as const;
const CURSOR = [
  'return event !== null && isVisible(event, member) ? event : null;',
  'return event;',
] as const;
const HANDOFF = ['.filter((handoff) => canSeeHandoff(handoff, viewer))', ''] as const;
const NUDGE = ['isTo(nudge) || nudge.onBehalfOf', 'true || nudge.onBehalfOf'] as const;

export const canaryMutants: Mutant[] = (
  [
    ['api-log', 'api', RECORD, ...LOG, 'Show every event of the log to every member.'],
    ['api-cursor', 'api', RECORD, ...CURSOR, 'Let a hidden id answer unlike an unknown one.'],
    [
      'api-session',
      'api',
      RECORD,
      ': tx.channelOf(actor.sessionId)',
      ": 'shared'",
      'Record what a private session does as shared.',
    ],
    ['api-handoffs', 'api', HANDOFFS, ...HANDOFF, 'List private handoffs to everyone.'],
    ['api-nudges', 'api', HANDOFFS, ...NUDGE, "List everyone's nudges."],
    [
      'api-visible',
      'api',
      VISIBLE,
      "channel === 'shared' ||\n    viewer",
      'true ||\n    viewer',
      'Show private items to everyone.',
    ],
    ['mcp-log', 'mcp', RECORD, ...LOG, 'Show every event to every agent.'],
    ['mcp-handoffs', 'mcp', HANDOFFS, ...HANDOFF, 'Give private handoffs to every agent.'],
    [
      'mcp-redact',
      'mcp',
      RULES,
      'Array.from(redact(text))',
      'Array.from(text)',
      'Store secrets in plain form.',
    ],
    ['cli-handoffs', 'cli', HANDOFFS, ...HANDOFF, 'List private handoffs in every terminal.'],
    ['cli-nudges', 'cli', HANDOFFS, ...NUDGE, "List everyone's nudges in every terminal."],
    ['dashboard-log', 'dashboard', RECORD, ...LOG, 'Show private events on every page.'],
    ['dashboard-handoffs', 'dashboard', HANDOFFS, ...HANDOFF, 'Show private handoffs on pages.'],
    [
      'hook-handoffs',
      'adapter',
      BRIEF,
      ...HANDOFF,
      'Put private handoffs into the brief of every agent.',
    ],
    [
      'hook-nudges',
      'adapter',
      BRIEF,
      'unreadNudges(tx, member.id)',
      'tx.memory.nudges().filter(({ readAt }) => readAt === null)',
      'Put the nudges to others into the brief of every agent.',
    ],
  ] as const
).map(([id, surface, file, search, replacement, description]) => ({
  id: `canary.${id}`,
  gate: 'canary leakage probes',
  file,
  search,
  replacement,
  description,
  test: `packages/evals/test/canary-${surface}.test.ts`,
}));
