/**
 * KC-250. Runs one scenario file from `scenarios/` as a test, with the live drivers.
 *
 * Purity: I/O through `live.ts`. Loopback only, no model, no `claude` or `codex`.
 * Reads: the scenario file, the fixtures and the generated hook files.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runScenario, validateScenario } from '../src/index.ts';
import { liveDrivers, withFixtures } from './live.ts';

export const SCENARIOS = join(import.meta.dirname, '..', 'scenarios');

export function scenarioTest(name: string): void {
  test(name, { timeout: 120_000 }, async () => {
    const text = readFileSync(join(SCENARIOS, name), 'utf8');
    const checked = validateScenario(withFixtures(JSON.parse(text)));
    assert.ok(checked.ok, `invalid: ${JSON.stringify(checked)}`);
    const drivers = liveDrivers();
    const report = await runScenario(checked.value, drivers);
    const debug = process.env['KC_SCENARIO_DEBUG'] ? `\n${drivers.log().join('\n')}` : '';
    // Anything not run is a failure here: the suite passes only when every step ran and matched.
    assert.equal(report.status, 'passed', `${report.reason}${debug}`);
  });
}
