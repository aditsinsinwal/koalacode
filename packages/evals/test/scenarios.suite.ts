/**
 * KC-250. The scenario suite (brief §11): every scenario in `scenarios/`, against a real room server
 * on loopback and the clients through their entry points. Run by `npm run test:scenarios`. Not a
 * `*.test.ts` file, so the unit run does not repeat it.
 *
 * Purity: I/O through `live.ts`. Loopback only, no model, no `claude` or `codex`.
 * Reads: the scenario files, the fixtures and the generated hook files.
 */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { SCENARIOS, scenarioTest } from './scenario-test.ts';

const files = readdirSync(SCENARIOS).filter((name) => name.endsWith('.json'));
/** Set it to run only scenarios whose file name holds it. */
const only = process.env['KC_SCENARIO'];

/** One file for each scenario that brief §11 lists, in its order. */
const BRIEF = [
  'three-stage-handoff',
  'switch-claude-to-codex',
  'lease-race',
  'subagent-acts-for-its-human',
  'viewer-edits',
  'approval-round-trip',
  'sole-human-self-approval',
  'canary-leakage',
  'stale-fence',
  'server-down',
];

test('every scenario in brief §11 has a file', () => {
  for (const id of BRIEF) assert.ok(files.includes(`${id}.json`), `no scenario ${id}`);
});

for (const name of files) {
  if (only === undefined || name.includes(only)) scenarioTest(name);
}
