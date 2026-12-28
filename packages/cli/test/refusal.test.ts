/**
 * Issue #96. I/O through the CLI process and a loopback room.
 * Reads synthetic command output and child exit codes.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { room } from './everyday-room.ts';

const main = fileURLToPath(new URL('../src/main.ts', import.meta.url));

test('everyday commands propagate room refusals to the shell', async (t) => {
  const { env, repo } = await room(t);
  async function refused(...args: string[]) {
    const child = spawn(process.execPath, [main, ...args], { cwd: repo, env });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (text) => {
      stderr += text;
    });
    const exit = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    assert.equal(exit, 1, `${args[0]}: ${stderr}`);
    return stderr;
  }

  // Issue #131: without a terminal they refuse before the room is asked.
  for (const command of ['approve', 'deny']) {
    assert.match(await refused(command, 'a_missing'), /asks a person at a terminal/);
  }
  env['CLAUDE_CODE_SESSION_ID'] = 'unregistered';
  for (const args of [
    ['claim', 'src/a.ts'],
    ['release', 'l_missing'],
    ['status'],
    ['brief'],
    ['goal'],
    ['decisions'],
    ['tasks'],
    ['nudge', 'list'],
    ['handoff', 'list'],
  ]) {
    assert.match(await refused(...args), /room does not know this session/);
  }
});
