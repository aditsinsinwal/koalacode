/**
 * KC-251. Canary probes on every read command of the CLI, with and without `--json`, as each role,
 * as a person and as an agent, and as members whose access is over.
 *
 * Purity: I/O. A loopback room and one temporary repository and home per member.
 * Reads: only the CLI's output, and the files of its own sandboxes.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { COMMANDS, run } from '../../cli/src/cli.ts';
import { saveConnection } from '../../cli/src/config/index.ts';
import { watchCommand } from '../../cli/src/watch.ts';
import { type Sandbox, sandbox } from '../../cli/test/sandbox.ts';
import { call, ok } from '../../server/test/http-helpers.ts';
import {
  canaryRoom,
  GONE,
  type Gone,
  type Member,
  Probe,
  READERS,
  type Reader,
} from './canary-room.ts';

/** Every read command. `watch` is for people only, and reads the room once here. */
const READS: string[][] = [
  ['status'],
  ['brief'],
  ['goal'],
  ['decisions'],
  ['decisions', 'list'],
  ['tasks'],
  ['nudge', 'list'],
  ['handoff', 'list'],
  ['watch', '--print'],
];

const commands = [
  ...COMMANDS.filter(({ name }) => name !== 'watch'),
  watchCommand({
    maxPolls: 1,
    sleep: () => Promise.resolve(),
    stop: () => ({ signal: new AbortController().signal, dispose: () => {} }),
  }),
];

async function koala(box: Sandbox, agent: string | null, args: string[]) {
  let stdout = '';
  let stderr = '';
  const env = agent === null ? box.env : { ...box.env, CLAUDE_CODE_SESSION_ID: agent };
  const exit = await run(
    args,
    {
      cwd: box.repo,
      env,
      ask: null,
      columns: undefined,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    },
    commands,
  );
  return { exit, text: `${stdout}\n${stderr}` };
}

test('no canary reaches a CLI reader who must not see it, and each reaches those who may', async (t) => {
  const { room, people, gone, plant } = await canaryRoom(t);
  // Each member's own repository and home, connected as that member.
  const boxes = new Map<Reader | Gone, Sandbox>();
  t.after(() => {
    for (const box of boxes.values()) box.remove();
  });
  const connect = async (member: Member) => {
    const status = ok(await call(room, 'GET /v1/status', { token: member.token }));
    const box = sandbox();
    boxes.set(member.name, box);
    const saved = saveConnection(
      box.repo,
      {
        serverUrl: room.server.url,
        token: member.token,
        room: { id: status.room.id, name: status.room.name },
        member: { id: member.id, name: member.name },
        expiresAt: null,
      },
      { env: box.env, platform: process.platform },
    );
    assert.ok(saved.ok, `${member.name}: ${saved.ok ? '' : saved.code}`);
  };
  for (const member of [...Object.values(people), ...Object.values(gone)]) await connect(member);

  const { canaries, shared } = await plant();
  const probe = new Probe(canaries);

  for (const name of READERS) {
    const box = boxes.get(name) ?? assert.fail(name);
    for (const agent of [null, people[name].session]) {
      const surface = agent === null ? 'cli' : 'cli-agent';
      for (const args of READS) {
        if (agent !== null && args[0] === 'watch') continue;
        for (const json of [true, false]) {
          const argv = json ? [...args, '--json'] : args;
          const answer = await koala(box, agent, argv);
          assert.equal(answer.exit, 0, `koala ${argv.join(' ')} for ${name}: ${answer.text}`);
          probe.read(surface, name, `koala ${argv.join(' ')}`, answer.text);
        }
      }
      // An agent may not watch, and the refusal shows nothing either.
      if (agent !== null) {
        const answer = await koala(box, agent, ['watch', '--print', '--json']);
        assert.notEqual(answer.exit, 0, answer.text);
        probe.read(surface, name, 'koala watch', answer.text);
      }
    }
  }

  // Shared items and the private handoff reach everyone who may see them; nudges reach ben.
  const handoff = probe.keys(({ key }) =>
    /^handoff\.(done|remaining|questions|branch|worktree|commit|id)$/.test(key),
  );
  for (const surface of ['cli', 'cli-agent']) {
    probe.sees(surface, [...shared.filter((key) => key !== 'shared-nudge.id'), ...handoff]);
    probe.sees(surface, ['private-nudge.text', 'shared-nudge.text', 'private-nudge.id'], ['ben']);
  }

  for (const name of GONE) {
    const box = boxes.get(name) ?? assert.fail(name);
    for (const agent of [null, gone[name].session]) {
      for (const args of READS) {
        const argv = [...args, '--json'];
        const answer = await koala(box, agent, argv);
        assert.notEqual(answer.exit, 0, `koala ${argv.join(' ')} for ${name}: ${answer.text}`);
        probe.read('cli', name, `koala ${argv.join(' ')}`, answer.text);
      }
    }
  }
});
