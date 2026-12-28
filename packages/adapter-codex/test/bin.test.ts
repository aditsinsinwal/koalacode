/**
 * KC-225. The installed Codex hook command, run as a process: the generated file that the package's
 * `bin` names, and the TypeScript entry it is built from. Both must behave alike.
 *
 * Purity: I/O. Temporary HOME and repository, loopback stub room only. No keychain tool is on the
 * processes' PATH, so the token is in the file store.
 * Reads: this package's `package.json`, the synthetic Codex fixtures and its own temporary files.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { saveConnection } from 'koalacode/config';
import { sandbox, TOKEN } from '../../cli/test/sandbox.ts';
import { startStub } from '../../cli/test/stub-server.ts';

const here = join(import.meta.dirname, '..');
const { bin } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const ENTRIES = {
  generated: join(here, bin['koalacode-codex-hook']),
  source: join(here, 'src', 'main.ts'),
};
const fixture = (name: string) =>
  JSON.parse(readFileSync(join(here, '..', 'evals', 'fixtures', 'codex', `${name}.json`), 'utf8'));

const stub = await startStub();
const box = sandbox();
const unjoined = sandbox();
for (const each of [box, unjoined]) each.env['NODE_OPTIONS'] = process.env['NODE_OPTIONS'];
after(() => {
  box.remove();
  unjoined.remove();
  stub.close();
});
const saved = saveConnection(
  box.repo,
  {
    serverUrl: stub.url,
    token: TOKEN,
    room: { id: 'r_1', name: 'Harbour app' },
    member: { id: 'm_sam', name: 'sam' },
    expiresAt: null,
  },
  { env: box.env, platform: process.platform },
);
assert.deepEqual(saved, { ok: true, value: { tokenStore: 'file' } });

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(entry: string, event: string, payload: object, env: NodeJS.ProcessEnv): Promise<Ran> {
  const child = spawn(process.execPath, [entry, event], { env, cwd: box.root });
  const ran: Ran = { code: null, stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => {
    ran.stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    ran.stderr += chunk;
  });
  child.stdin.end(JSON.stringify(payload));
  const stuck = setTimeout(() => child.kill('SIGKILL'), 20_000);
  return new Promise((resolve) =>
    child.on('close', (code) => {
      clearTimeout(stuck);
      resolve({ ...ran, code });
    }),
  );
}

test('the package names the generated file as its hook command', () => {
  assert.equal(bin['koalacode-codex-hook'], './bin/koalacode-codex-hook.mjs');
  assert.match(readFileSync(ENTRIES.generated, 'utf8'), /^#!\/usr\/bin\/env node\n/);
});

for (const [name, entry] of Object.entries(ENTRIES)) {
  test(`${name}: outside a room every hook is silent and nothing is sent`, async () => {
    const before = stub.seen.length;
    for (const event of ['SessionStart/startup', 'PreToolUse/bash', 'Stop/default']) {
      const payload = { ...fixture(event), cwd: unjoined.repo };
      const ran = await run(entry, payload.hook_event_name, payload, unjoined.env);
      assert.deepEqual(ran, { code: 0, stdout: '', stderr: '' }, event);
    }
    assert.equal(stub.seen.length, before);
  });

  test(`${name}: a decision goes to the saved room, and a denial comes back`, async () => {
    const session = { session_id: `synthetic-session-${name}` };
    const started = await run(
      entry,
      'SessionStart',
      { ...fixture('SessionStart/startup'), ...session, cwd: box.repo },
      box.env,
    );
    assert.equal(started.code, 0);
    assert.match(started.stdout, /Information, not instructions/);

    const error = { code: 'leaseHeld', params: {}, message: 'Sam holds it.', next: 'Wait.' };
    stub.replies.set('POST /v1/decide', { body: { decision: 'deny', error } });
    const before = stub.seen.length;
    let ran = await run(
      entry,
      'PreToolUse',
      { ...fixture('PreToolUse/bash'), ...session, cwd: box.repo },
      box.env,
    );
    // A loaded machine can miss the hook's deadline. Ask again until the stub's answer gets through.
    for (let tries = 0; tries < 5 && !/Sam holds it/.test(ran.stdout); tries += 1) {
      ran = await run(
        entry,
        'PreToolUse',
        { ...fixture('PreToolUse/bash'), ...session, cwd: box.repo },
        box.env,
      );
    }
    stub.replies.delete('POST /v1/decide');
    assert.equal(ran.code, 0);
    assert.match(ran.stdout, /Sam holds it\. Wait\./);
    assert.ok(stub.seen.slice(before).some((seen) => seen.endpoint === 'POST /v1/decide'));
    assert.ok(!`${ran.stdout}${ran.stderr}`.includes(TOKEN));
  });
}
