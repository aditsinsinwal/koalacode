/**
 * KC-232. Exercise the installed handler and synthetic broken hooks.
 *
 * Purity: fixture I/O.
 * Reads: the workspace adapter package and temporary files.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { checkHooks } from '../src/doctor/hooks.ts';
import { createPrompt } from '../src/prompt.ts';

const context = {
  env: {},
  cwd: tmpdir(),
  flags: {},
  args: [],
  session: null,
  prompt: createPrompt({}, null),
};

test('the installed Claude Code handler answers a synthetic PreToolUse without a room', async () => {
  const results = await checkHooks(context);
  assert.equal(results.find((check) => check.step === 'claude-code hook')?.result, 'passed');
});

test('silent success, the wrong session id and a crash all fail without printing child output', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'koala-probe-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = join(cwd, 'fixture.mjs');
  const adapter = { name: 'claude-code', version: '0.0.0', entry: pathToFileURL(file).href };
  for (const stdout of [
    '',
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: { koala_session_id: 'canary' },
      },
    }),
    'canary',
  ]) {
    writeFileSync(
      file,
      `export function runHook() { return {exitCode:0,stdout:${JSON.stringify(stdout)},stderr:''} }`,
    );
    const [check] = await checkHooks(context, [adapter]);
    assert.equal(check?.result, 'failed');
    assert.doesNotMatch(JSON.stringify(check), /canary/);
  }
  writeFileSync(file, "throw new Error('canary');");
  const [check] = await checkHooks(context, [adapter]);
  assert.equal(check?.result, 'failed');
  assert.doesNotMatch(JSON.stringify(check), /canary/);
});
