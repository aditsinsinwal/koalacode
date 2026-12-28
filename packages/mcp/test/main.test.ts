/**
 * KC-211. The `koalacode-mcp` executable, with a saved room and the stub server.
 *
 * Purity: I/O. Temporary directory and loopback only. No keychain tool is on its PATH.
 * Reads: only its own temporary files.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { saveConnection } from 'koalacode/config';
import { sandbox, TOKEN } from '../../cli/test/sandbox.ts';
import { startProxy, startStub } from '../../cli/test/stub-server.ts';

const script = join(import.meta.dirname, '..', 'src', 'main.ts');
const stub = await startStub();
const box = sandbox();
after(async () => {
  box.remove();
  await stub.close();
});

/** Starts the executable, calls one tool and returns everything it printed. */
function callStatus(project: string, more: Record<string, string> = {}): Promise<string> {
  const env = { ...box.env, CLAUDE_CODE_SESSION_ID: 's_1', CLAUDE_PROJECT_DIR: project, ...more };
  const child = spawn(process.execPath, [script], { env, cwd: box.root });
  let printed = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => {
      printed += chunk;
    });
  }
  const call = { name: 'room_status', arguments: {} };
  child.stdin.end(
    `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: call })}\n`,
  );
  return new Promise((resolve) => child.on('close', () => resolve(printed)));
}

test('a folder with no saved room says how to join, and sends nothing', async () => {
  const printed = await callStatus(box.repo);
  assert.match(printed, /koala join/);
  assert.match(printed, /"isError":true/);
  assert.equal(stub.seen.length, 0);
});

function saveRoom() {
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
  assert.ok(saved.ok);
}

test('the saved room is used, and the token is never printed', async () => {
  saveRoom();
  const printed = await callStatus(box.repo);
  assert.ok(stub.seen.length > 0);
  assert.doesNotMatch(printed, /"isError":true/);
  assert.ok(!printed.includes(TOKEN));
});

test('never sends through a proxy named in the environment (issue #85)', async (t) => {
  const proxy = await startProxy();
  t.after(proxy.close);
  saveRoom();
  stub.seen.length = 0;
  const printed = await callStatus(box.repo, proxy.env);
  assert.doesNotMatch(printed, /"isError":true/);
  assert.deepEqual(proxy.seen, []);
  const status = stub.seen.find((seen) => seen.endpoint === 'GET /v1/status');
  assert.equal(status?.headers['authorization'], `Bearer ${TOKEN}`);
});
