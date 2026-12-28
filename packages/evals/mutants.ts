/**
 * KC-251. Pure data. Reads nothing.
 *
 * Breaks of the room's visibility filters and redaction that the canary probes must catch, each
 * through the surface that reads it: the API, the MCP server, the CLI, the dashboard and the hooks.
 */
import type { Mutant } from '../../scripts/kit/mutants.ts';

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
