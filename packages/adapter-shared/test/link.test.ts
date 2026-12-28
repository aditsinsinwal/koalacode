/**
 * KC-222. I/O confined to a loopback room and temporary hook state.
 * Reads one synthetic child fixture from each client.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runHook as claude } from '../../adapter-claude-code/src/hook.ts';
import { runHook as codex } from '../../adapter-codex/src/index.ts';
import { events, newRoom } from '../../server/test/http-helpers.ts';

for (const [client, hook, fixture] of [
  ['claude-code', claude, 'subagent-read'],
  ['codex', codex, 'subagent-mcp'],
] as const) {
  test(`${client} links a child before its first decision even without a start hook`, async (t) => {
    const room = await newRoom(t);
    const stateDir = dirname(room.file);
    const cwd = join(stateDir, 'repo');
    mkdirSync(join(cwd, '.git'), { recursive: true });
    const raw = JSON.parse(
      readFileSync(
        new URL(`../../evals/fixtures/${client}/PreToolUse/${fixture}.json`, import.meta.url),
        'utf8',
      ),
    );
    const result = await hook('PreToolUse', JSON.stringify({ ...raw, cwd }), {
      env: {},
      stateDir,
      now: Date.now,
      randomId: randomUUID,
      connect: async () => ({
        ok: true,
        value: { serverUrl: room.server.url, token: room.owner.token },
      }),
    });
    assert.equal(result.exitCode, 0);
    const log = events(room);
    const linked = log.find((e) => e.kind === 'subagent.started');
    assert.equal(linked?.actor_id, `agent:${client}:${raw.session_id}`);
    const child = log.filter((e) => e.actor_id === `subagent:${client}:${raw.agent_id}`);
    assert.equal(child.length, 1, JSON.stringify(log.map((e) => e.kind)));
    assert.equal(child[0]?.on_behalf_of, `human:${room.owner.id}`);
  });
}
