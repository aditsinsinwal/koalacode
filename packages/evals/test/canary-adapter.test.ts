/**
 * KC-251. Canary probes on the brief and its deltas as the hooks of both adapters give them to an
 * agent: what `SessionStart` and `UserPromptSubmit` print, through the adapters' own dispatch, as
 * each role and as members whose access ended after their session started.
 *
 * Purity: I/O. A loopback room, and a temporary repository and hook state per member and client.
 * Reads: the fixtures of the hooks, what the hooks print, and the room's file for prompt text.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { runHook as claude } from '../../adapter-claude-code/src/hook.ts';
import { runHook as codex } from '../../adapter-codex/src/index.ts';
import { events } from '../../server/test/http-helpers.ts';
import { canaryRoom, GONE, type Member, Probe, READERS } from './canary-room.ts';

const CLIENTS = [
  ['claude-code', claude, 'prompt'],
  ['codex', codex, 'default'],
] as const;

const fixture = (client: string, path: string): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/${client}/${path}.json`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>;

for (const [client, hook, prompt] of CLIENTS) {
  test(`${client}: no canary reaches an agent that must not see it, and each reaches those who may`, async (t) => {
    const { room, people, gone, plant } = await canaryRoom(t);
    const root = dirname(room.file);
    /** One agent of `member`, in its own repository and hook state. */
    const agent = (member: Member, tag = '') => {
      const dir = join(root, `${client}-${member.name}${tag}`);
      const cwd = join(dir, 'repo');
      mkdirSync(join(cwd, '.git'), { recursive: true });
      const session = `cnry-${client}-${member.name}${tag}`;
      const deps = {
        env: {},
        stateDir: join(dir, 'state'),
        now: Date.now,
        randomId: randomUUID,
        connect: async () => ({
          ok: true as const,
          value: { serverUrl: room.server.url, token: member.token },
        }),
      };
      return async (event: string, path: string, extra: object = {}) => {
        const input = { ...fixture(client, path), session_id: session, cwd, ...extra };
        const result = await hook(event, JSON.stringify(input), deps);
        assert.equal(result.exitCode, 0, `${event} for ${member.name}: ${result.stderr}`);
        return `${result.stdout}\n${result.stderr}`;
      };
    };

    // Every agent starts before anything is planted, so its first prompt reads a delta of it all.
    const agents = new Map<string, ReturnType<typeof agent>>();
    for (const member of [...Object.values(people), ...Object.values(gone)]) {
      const each = agent(member);
      agents.set(member.name, each);
      await each('SessionStart', 'SessionStart/startup');
    }
    const { canaries, shared } = await plant();
    // ana's own agent sends a prompt. Its text never leaves her machine, not even in a hash's place.
    const words = `cnryPROMPT${randomBytes(8).toString('hex')}`;
    const probe = new Probe([...canaries, { key: 'prompt', value: words, who: [] }]);
    const writer = agent(people.ana, '-writer');
    await writer('SessionStart', 'SessionStart/startup');
    probe.read(
      client,
      'ana',
      'own prompt',
      await writer('UserPromptSubmit', `UserPromptSubmit/${prompt}`, { prompt: words }),
    );

    for (const name of READERS) {
      const each = agents.get(name) ?? assert.fail(name);
      const said = await each('UserPromptSubmit', `UserPromptSubmit/${prompt}`);
      probe.read(client, name, 'UserPromptSubmit', said);
      // A second prompt, and a new session's brief.
      probe.read(
        client,
        name,
        'UserPromptSubmit again',
        await each('UserPromptSubmit', `UserPromptSubmit/${prompt}`),
      );
      const fresh = agent(people[name], '-fresh');
      probe.read(client, name, 'SessionStart', await fresh('SessionStart', 'SessionStart/startup'));
    }
    for (const name of GONE) {
      const each = agents.get(name) ?? assert.fail(name);
      probe.read(
        client,
        name,
        'UserPromptSubmit',
        await each('UserPromptSubmit', `UserPromptSubmit/${prompt}`),
      );
    }
    assert.ok(!JSON.stringify(events(room)).includes(words), 'the prompt is in the room');

    // The goal, decisions, tasks, leases and the shared handoff reach every agent; the private
    // handoff reaches those who may see it, and nudges the agent of the one they are for.
    const handoff = probe.keys(({ key }) =>
      /^handoff\.(done|remaining|questions|branch|worktree|commit)$/.test(key),
    );
    probe.sees(client, [...shared.filter((key) => !key.includes('nudge')), ...handoff]);
    probe.sees(client, ['private-nudge.text', 'shared-nudge.text'], ['ben']);
  });
}
