/**
 * KC-226. Pure data. Reads only the literal changes below, one per fresh copy.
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
