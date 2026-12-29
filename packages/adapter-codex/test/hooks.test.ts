/**
 * KC-221. Codex hooks against an in-memory room.
 * Purity: I/O. Reads synthetic fixtures and writes temporary adapter state only.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Endpoint, ReportedEvent, RequestOf } from '@koalacode/core';
import { type Client, type ClientOptions, createClient } from 'koalacode/client';
import { startStub } from '../../cli/test/stub-server.ts';
import { EXAMPLES } from '../../core/test/api-examples.ts';
import { type Deps, runHook } from '../src/index.ts';
import { roomLookup } from '../src/lookup.ts';

const fixtures = new URL('../../evals/fixtures/codex/', import.meta.url);
const start = 'SessionStart/startup',
  pre = 'PreToolUse/bash',
  permission = 'PermissionRequest/bash',
  post = 'PostToolUse/bash',
  prompt = 'UserPromptSubmit/default';
const register = 'POST /v1/sessions',
  decide = 'POST /v1/decide',
  child = 'POST /v1/sessions/{id}/subagents',
  status = 'GET /v1/status';
const session = 'synthetic-session_id',
  agent = 'synthetic-agent_id';
const error = (code: string) => ({
  code,
  params: code === 'roomUnreachable' ? { reason: 'no-connection' } : {},
  message: 'Refused.',
  next: 'Check the room.',
});
const refusal = (code: string) => ({ decision: 'deny', error: error(code) });
const output = (result: { stdout: string }) =>
  result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : undefined;

function setup(t: TestContext) {
  const stateDir = realpathSync(mkdtempSync(join(tmpdir(), 'kc221-')));
  const cwd = join(stateDir, 'repo');
  mkdirSync(join(cwd, '.git'), { recursive: true });
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const calls: {
    endpoint: Endpoint;
    options: ClientOptions;
    args: { body?: unknown; query?: unknown };
  }[] = [];
  const replies = new Map<Endpoint, unknown[]>();
  const fake = (options: ClientOptions): Client =>
    ({
      call: async (endpoint: Endpoint, args: { body?: unknown; query?: unknown } = {}) => {
        calls.push({ endpoint, options, args });
        const reply = replies.get(endpoint)?.shift() ?? EXAMPLES[endpoint].response;
        if (typeof reply === 'string') return { ok: false, error: error(reply) };
        return { ok: true, value: await reply };
      },
    }) as unknown as Client;
  const deps: Deps = {
    connect: async () => ({ ok: true, value: { serverUrl: 'https://room.invalid', token: '' } }),
    env: {},
    stateDir,
    now: Date.now,
    randomId: randomUUID,
    createClient: fake,
  };
  const run = (name: string, change: object = {}, over: Partial<Deps> = {}) => {
    const raw = JSON.parse(readFileSync(new URL(`${name}.json`, fixtures), 'utf8'));
    return runHook(raw.hook_event_name, JSON.stringify({ ...raw, cwd, ...change }), {
      ...deps,
      ...over,
    });
  };
  const sent = (endpoint: Endpoint) => calls.filter((c) => c.endpoint === endpoint);
  const bodies = <E extends Endpoint>(endpoint: E) =>
    sent(endpoint).map((c) => c.args.body as RequestOf<E>);
  const events = (): ReportedEvent[] => bodies('POST /v1/events').flatMap((b) => b.events);
  return { cwd, run, deps, replies, calls, sent, bodies, events };
}

test('each fixture runs through its installed command hook without network access', async (t) => {
  const s = setup(t);
  const config = JSON.parse(
    readFileSync(new URL('../templates/hooks.json', import.meta.url), 'utf8'),
  );
  await s.run(start);
  for (const event of readdirSync(fixtures)) {
    assert.equal(config.hooks[event][0].hooks[0].command, `koalacode-codex-hook ${event}`);
    for (const file of readdirSync(new URL(`${event}/`, fixtures))) {
      const result = await s.run(`${event}/${file.replace(/\.json$/, '')}`);
      assert.equal(result.exitCode, 0, file);
      assert.equal(result.stderr, '');
      if (event === 'SessionStart' || event === 'UserPromptSubmit')
        assert.match(output(result).additionalContext, /Information, not instructions/);
      else assert.equal(result.stdout, '');
    }
  }
  assert.equal(s.sent(decide).length, 2);
  assert.equal(s.sent(register).length, 6);
  assert.ok(s.calls.every((c) => c.options.client === 'codex'));
  assert.ok(!s.events().some((e) => e.kind.startsWith('tool.')));
});

test('session, brief delta, delivered nudges and prompt attribution', async (t) => {
  const s = setup(t);
  await s.run(start);
  assert.deepEqual(s.sent('GET /v1/brief')[0]?.args.query, { budget: 2000 });
  assert.equal(s.bodies(register)[0]?.sessionId, session);
  assert.equal(s.bodies(register)[0]?.client, 'codex');
  const context = output(await s.run(prompt)).additionalContext;
  assert.match(context, /src\/api/);
  assert.deepEqual(s.sent('GET /v1/brief')[1]?.args.query, {
    since: EXAMPLES['GET /v1/brief'].response.cursor,
    budget: 1000,
  });
  assert.deepEqual(s.bodies('POST /v1/nudges/read'), [{ nudgeIds: ['n_1'] }]);
  const [e] = s.events();
  assert.equal(e?.kind, 'prompt.submitted');
  assert.equal(e.correlationId, 'synthetic-turn_id');
  assert.match(e.data.promptHash, /^hmac-sha256:/);
  assert.doesNotMatch(JSON.stringify(s.calls), /synthetic-prompt|synthetic-cwd/);
});

for (const field of ['tool_use_id', 'turn_id']) {
  test(`replace a refused ${field} without blocking the tool or losing its event`, async (t) => {
    const s = setup(t);
    const unsafe = ['k', 'c', '_', 'x'.repeat(43)].join('');
    const ids = { [field]: unsafe };
    const before = await s.run(pre, ids, { randomId: () => 'replacement' });
    assert.equal(before.exitCode, 0);
    assert.equal(before.stdout, '');
    assert.equal(s.sent(decide).length, 1);
    if (field === 'tool_use_id') assert.equal(s.bodies(decide)[0]?.callId, 'replacement');
    else assert.equal(s.sent(decide)[0]?.options.correlationId, undefined);

    const after = await s.run(post, { ...ids, tool_response: { exit_code: 0 } });
    assert.equal(after.exitCode, 0);
    const event = s.events().find((e) => e.kind === 'tool.completed');
    assert.ok(event);
    if (field === 'turn_id') assert.equal(event.correlationId, 'unknown');
    assert.ok(!JSON.stringify([s.calls, before, after]).includes(unsafe));
  });
}

test('gate retries the same id with Codex leases and keeps denials', async (t) => {
  const s = setup(t);
  s.replies.set(decide, [
    refusal('leaseRequired'),
    { decision: 'allow' },
    refusal('newCode'),
    refusal('principalUnresolved'),
    refusal('principalUnresolved'),
  ]);
  s.replies.set('GET /v1/leases', [
    { items: [{ id: 'lease', holder: `agent:codex:${session}`, fence: 3, state: 'live' }] },
  ]);
  const patch = {
    tool_name: 'apply_patch',
    tool_input: {
      command:
        '*** Begin Patch\n*** Update File: a\n*** Move to: b\n*** Delete File: c\n*** End Patch',
    },
  };
  assert.equal((await s.run(pre, patch)).stdout, '');
  const [first, retry] = s.bodies(decide);
  assert.deepEqual(first?.paths, ['a', 'b', 'c']);
  assert.equal(first?.destructive, 'delete-files');
  assert.equal(first?.action, 'write');
  assert.match(first?.callHash ?? '', /^hmac-sha256:/);
  assert.equal(first?.callId, 'synthetic-tool_use_id');
  assert.deepEqual(retry, { ...first, leases: [{ leaseId: 'lease', fence: 3 }] });
  for (let i = 0; i < 2; i++)
    assert.match(output(await s.run(pre)).permissionDecisionReason, /Refused\. Check the room/);
  assert.equal(s.sent(decide).length, 5);
  assert.doesNotMatch(JSON.stringify(s.calls), /synthetic-output|Begin Patch/);
});

test('gate precedes identity rewrite and children always register under the root', async (t) => {
  const s = setup(t);
  const tool = {
    tool_name: 'mcp__koalacode__room_status',
    tool_input: { keep: 1, koala_session_id: 'bad', koala_subagent_id: 'bad' },
  };
  const root = output(await s.run(pre, tool));
  assert.equal(root.permissionDecision, 'allow');
  assert.deepEqual(root.updatedInput, { keep: 1, koala_session_id: session });
  await s.run('SubagentStart/default');
  for (const id of [agent, 'nested']) {
    const result = output(await s.run(pre, { ...tool, agent_id: id }));
    assert.deepEqual(result.updatedInput, {
      keep: 1,
      koala_session_id: session,
      koala_subagent_id: id,
    });
    assert.equal(s.sent(decide).at(-1)?.options.subagentId, id);
  }
  assert.deepEqual(
    s.bodies(child),
    [agent, 'nested'].map((subagentId) => ({ subagentId, parentSubagentId: null })),
  );
  assert.ok(s.sent(child).every((c) => c.options.sessionId === session && !c.options.subagentId));
  s.replies.set(child, ['principalUnresolved']);
  assert.equal(
    output(await s.run(pre, { ...tool, agent_id: 'missing' })).permissionDecision,
    'deny',
  );
  assert.equal(s.sent(decide).length, 3);
  s.replies.set(decide, [refusal('roleDenied')]);
  assert.equal(output(await s.run(pre, tool)).permissionDecision, 'deny');
  assert.equal((await s.run('PreToolUse/subagent-mcp')).stdout, '');
  assert.equal(
    output(await s.run(pre, { tool_input: { command: 'true && koala status' } }))
      .permissionDecision,
    'deny',
  );
});

for (const mode of ['open', 'closed', 'open-reads']) {
  test(`unreachable room in ${mode}`, async (t) => {
    const s = setup(t);
    s.replies.set(register, [{ ...EXAMPLES[register].response, failMode: mode }]);
    await s.run(start);
    for (const read of [false, true]) {
      const change = read ? { tool_name: 'Read', tool_input: { file_path: 'a' } } : {};
      const denied = mode === 'closed' || (!read && mode === 'open-reads');
      s.replies.set(decide, ['roomUnreachable']);
      s.replies.set(status, ['roomUnreachable']);
      assert.equal(
        output(await s.run(pre, change))?.permissionDecision,
        denied ? 'deny' : undefined,
      );
      assert.equal(
        output(await s.run(permission, change))?.decision.behavior,
        denied ? 'deny' : undefined,
      );
    }
    assert.equal(s.sent(status).length, 2);
    assert.equal(s.sent(decide).length, 2);
    s.replies.set(status, ['principalUnresolved']);
    assert.equal(output(await s.run(permission)).decision.behavior, 'deny');
    s.replies.set(decide, [new Promise(() => {})]);
    assert.equal(
      output(await s.run(pre, {}, { timeoutMs: 20 }))?.permissionDecision,
      mode === 'open' ? undefined : 'deny',
    );
  });
}

test('permission with unknown mode abstains and never asks for a decision', async (t) => {
  const s = setup(t);
  s.replies.set(status, ['roomUnreachable']);
  assert.equal((await s.run(permission)).stdout, '');
  assert.deepEqual(
    s.calls.map((c) => c.endpoint),
    [status],
  );
  assert.equal(s.calls[0]?.options.sessionId, session);
});

test('only explicit Bash and MCP results are reported, including offline recovery', async (t) => {
  const s = setup(t);
  s.replies.set(register, [{ ...EXAMPLES[register].response, failMode: 'open' }]);
  await s.run(start);
  await s.run('SubagentStart/default');
  s.replies.set('POST /v1/events', ['roomUnreachable']);
  for (const exit_code of [0, 1, '0', null]) await s.run(post, { tool_response: { exit_code } });
  for (const isError of [false, true, 'false'])
    await s.run('PostToolUse/subagent-mcp', { tool_response: { isError } });
  await s.run(post, { tool_name: 'unknown', tool_response: { exit_code: 0, isError: false } });
  assert.deepEqual(
    s.events().map((e) => e.kind),
    ['tool.completed', 'tool.failed', 'tool.completed', 'tool.failed'],
  );
  assert.equal(s.events()[2]?.subagentId, agent);
  await s.run(prompt);
  const last = s.events().at(-1);
  assert.equal(last?.clientEventId, s.events()[0]?.clientEventId);
  assert.equal(last?.kind, 'tool.completed');
  assert.ok(last.data.offline);
});

test('continuations cancel pending stops and later turns retain attribution', async (t) => {
  const s = setup(t);
  await s.run(start);
  await s.run('SubagentStart/default');
  await s.run('SubagentStop/default');
  await s.run('Stop/default');
  await s.run('PreToolUse/subagent-mcp');
  await s.run(pre);
  await s.run(pre, { turn_id: 'next' });
  assert.deepEqual(s.events(), []);
  await s.run('SubagentStop/default');
  await s.run('Stop/default');
  await s.run(pre, { turn_id: 'later' });
  assert.deepEqual(
    s.events().map((e) => [e.kind, e.subagentId, e.correlationId]),
    [
      ['turn.ended', null, 'synthetic-turn_id'],
      ['subagent.ended', agent, 'synthetic-turn_id'],
    ],
  );
  await s.run('Stop/default', { turn_id: 'later' });
  await s.run('SessionEnd/default');
  assert.equal(s.events().at(-1)?.correlationId, 'later');
  assert.deepEqual(s.bodies('POST /v1/sessions/{id}/end'), [{ leases: 'pending' }]);
});

test('malformed gates block without exposing input or acting as a person', async (t) => {
  const s = setup(t);
  for (const change of [
    { session_id: '../x' },
    { agent_id: 0 },
    { turn_id: null },
    { tool_use_id: '' },
    { tool_input: [] },
    { tool_name: 123 },
    { hook_event_name: 'Stop' },
  ]) {
    assert.equal((await s.run(pre, change)).exitCode, 2);
  }
  assert.equal((await runHook('PreToolUse', '{', s.deps)).exitCode, 2);
  assert.equal((await runHook('Stop', '{', s.deps)).stdout, '');
  assert.deepEqual(s.calls, []);
});

const patchCall = (command: string) => ({
  tool_name: 'apply_patch',
  tool_input: { command: `*** Begin Patch\n${command}\n*** End Patch` },
});

for (const [label, folder, target, expected, remote] of [
  ['linked root', 'alias', 'a', 'a'],
  ['linked subfolder', 'sub', 'a', 'src/a'],
  ['absolute through link', 'repo', 'absolute', 'src/a'],
  ['internal link', 'repo', 'link/a', 'src/a'],
  ['remote from linked cwd', 'alias', 'link/a', 'link/a', true],
] as const) {
  test(`patch placement with ${label}`, async (t) => {
    const s = setup(t);
    const base = s.deps.stateDir;
    mkdirSync(join(s.cwd, 'src'));
    symlinkSync(s.cwd, join(base, 'alias'));
    symlinkSync(join(s.cwd, 'src'), join(base, 'sub'));
    symlinkSync('src', join(s.cwd, 'link'));
    const file = target === 'absolute' ? join(base, 'alias', 'src', 'a') : target;
    await s.run(pre, {
      cwd: join(base, folder),
      tool_target_is_remote: remote,
      ...patchCall(`*** Update File: ${file}\n@@\n-a\n+b`),
    });
    const [call] = s.bodies(decide);
    assert.deepEqual([call?.paths, call?.outsideRepo], [[expected], false]);
  });
}

test('a patch on the repository folder itself is refused in words (#88)', async (t) => {
  const s = setup(t);
  for (const file of ['.', s.cwd, `${s.cwd}/`]) {
    const result = output(await s.run(pre, patchCall(`*** Update File: ${file}\n@@\n-a\n+b`)));
    assert.equal(result?.permissionDecision, 'deny', file);
    assert.match(
      String(result?.permissionDecisionReason),
      /repository folder itself.*Name the files/,
    );
  }
  assert.equal(s.sent(decide).length, 0);
});

test('a patch on the repository folder is refused even when an open room is unreachable (#92)', async (t) => {
  const s = setup(t);
  s.replies.set(register, [{ ...EXAMPLES[register].response, failMode: 'open' }]);
  await s.run(start);
  const root = patchCall('*** Update File: .\n@@\n-a\n+b');
  const file = patchCall('*** Update File: a\n@@\n-a\n+b');
  // A known session, a new one that must register first, and a sub-agent not yet linked.
  const outage = () => {
    for (const endpoint of [register, decide, child] as Endpoint[]) {
      s.replies.set(endpoint, ['roomUnreachable']);
    }
  };
  for (const change of [{}, { session_id: 'synthetic-session_02' }, { agent_id: agent }]) {
    const label = JSON.stringify(change);
    outage();
    const open = await s.run(pre, { ...change, ...file });
    assert.deepEqual([open.exitCode, open.stdout], [0, ''], label);
    outage();
    const result = output(await s.run(pre, { ...change, ...root }));
    assert.equal(result?.permissionDecision, 'deny', label);
    assert.match(String(result?.permissionDecisionReason), /repository folder itself/, label);
  }
});

for (const [label, header] of [
  ['leading spaces', '  *** Delete File: src/secret.ts'],
  ['leading tab', '\t*** Delete File: src/secret.ts'],
  ['trailing spaces', '*** Delete File: src/secret.ts  '],
  ['CRLF', ' *** Delete File: src/secret.ts \r'],
] as const) {
  test(`patch headers with ${label}`, async (t) => {
    const s = setup(t);
    await s.run(
      pre,
      patchCall(
        `*** Add File: a\r\n+hello\r\n${header}\n  *** Update File: b  \n\t*** Move to: c  `,
      ),
    );
    const [call] = s.bodies(decide);
    assert.deepEqual(call?.paths, ['a', 'src/secret.ts', 'b', 'c']);
    assert.equal(call.destructive, 'delete-files');
  });
}

for (const mode of ['open', 'closed', 'open-reads']) {
  test(`unregistered child during outage in ${mode}`, async (t) => {
    const s = setup(t);
    s.replies.set(register, [{ ...EXAMPLES[register].response, failMode: mode }]);
    await s.run(start);
    for (const [change, read] of [
      [{ tool_name: 'mcp__koalacode__room_status', tool_input: { koala_session_id: 'bad' } }, true],
      [patchCall('*** Delete File: a'), false],
      [{}, false],
    ] as const) {
      s.replies.set(child, ['roomUnreachable']);
      const result = await s.run(pre, { ...change, agent_id: agent });
      const reply = output(result);
      if (mode === 'closed' || (mode === 'open-reads' && !read)) {
        assert.equal(reply.permissionDecision, 'deny');
        assert.match(reply.permissionDecisionReason, /cannot be reached/);
      } else if (read) {
        assert.equal(reply.permissionDecision, 'allow');
        assert.deepEqual(reply.updatedInput, {
          koala_session_id: session,
          koala_subagent_id: agent,
        });
      } else assert.equal(result.stdout, '');
    }
    s.replies.set(child, ['principalUnresolved']);
    assert.equal(output(await s.run(pre, { agent_id: agent })).permissionDecision, 'deny');
    assert.equal(s.sent(child).length, 4);
    assert.equal(s.sent(decide).length, 0);
  });
}

test('child session registration outage uses the last known room mode', async (t) => {
  const s = setup(t);
  s.replies.set(register, [
    { ...EXAMPLES[register].response, failMode: 'open' },
    'roomUnreachable',
    'principalUnresolved',
  ]);
  await s.run(start);
  const change = { agent_id: agent, session_id: 'different' };
  assert.equal((await s.run(pre, change)).stdout, '');
  assert.equal(output(await s.run(pre, change)).permissionDecision, 'deny');
  assert.equal(s.sent(child).length, 0);
});

test('CLI guard distinguishes commands from arguments', async (t) => {
  const s = setup(t);
  for (const command of [
    'koala status',
    "bash -lc 'koala status'",

    'env FOO=1 ./bin/koalacode status',
    'npx --yes koala status',
    'echo $(koala status)',
    'true && "koala" status',
  ]) {
    assert.equal(
      output(await s.run(pre, { tool_input: { command } })).permissionDecision,
      'deny',
      command,
    );
  }
  for (const command of [
    'cd ~/projects/koalacode && npm test',
    'git -C /w/koalacode status',
    'grep -r koalacode src',
    'echo "try koala status"',
  ]) {
    assert.equal((await s.run(pre, { tool_input: { command } })).stdout, '', command);
  }
});

test('people-only koala commands are refused as people-only, behind wrappers (#131)', async (t) => {
  const s = setup(t);
  const notConnected = async () => ({ ok: false as const, code: 'notConnected' });
  for (const command of [
    'koala approve p_1',
    'env -u CODEX_THREAD_ID koala approve p_1',
    'timeout 9 koala deny p_1',
    "bash -lc 'exec koala approve p_1'",
  ]) {
    for (const over of [{}, { connect: notConnected }]) {
      const out = output(await s.run(pre, { tool_input: { command } }, over));
      assert.equal(out.permissionDecision, 'deny', command);
      assert.match(out.permissionDecisionReason, /is for people only/, command);
      assert.match(out.permissionDecisionReason, /in their own terminal/, command);
    }
  }
  assert.equal(s.calls.length, 0);
  const other = output(await s.run(pre, { tool_input: { command: 'koala status' } }));
  assert.match(other.permissionDecisionReason, /cannot identify this agent/);
});

test('patch paths locate their own room before cwd, including a move destination', async (t) => {
  const s = setup(t);
  const other = join(s.deps.stateDir, 'other');
  mkdirSync(join(other, '.git'), { recursive: true });
  const roots: string[] = [];
  const connect: Deps['connect'] = async (root) => {
    roots.push(root);
    return root === s.cwd ? s.deps.connect(root) : { ok: false, code: 'notConnected' };
  };
  const patch = patchCall(`*** Update File: original\n*** Move to: ${s.cwd}/new/file`);
  const result = output(await s.run(pre, { cwd: other, ...patch }, { connect }));
  assert.deepEqual(roots, [other, s.cwd]);
  assert.equal(result?.permissionDecision, 'deny');
  assert.match(result.permissionDecisionReason, /split.*per repository/i);
  assert.deepEqual(s.calls, []);
  roots.length = 0;
  await s.run(pre, { cwd: other, ...patchCall(`*** Add File: ${s.cwd}/new/file`) }, { connect });
  assert.deepEqual(roots, [s.cwd]);
  assert.deepEqual(s.bodies(decide)[0]?.paths, ['new/file']);
  roots.length = 0;
  await s.run(pre, { cwd: other, ...patch, tool_target_is_remote: true }, { connect });
  assert.deepEqual(roots, [other]);
});

test('patches across two rooms are denied in either order without a request', async (t) => {
  const s = setup(t);
  const other = join(s.deps.stateDir, 'other');
  mkdirSync(join(other, '.git'), { recursive: true });
  for (const [a, b] of [
    [s.cwd, other],
    [other, s.cwd],
  ]) {
    const patch = patchCall(`*** Add File: ${a}/a\n*** Add File: ${b}/b`);
    const result = output(await s.run(pre, patch));
    assert.equal(result?.permissionDecision, 'deny');
    assert.match(result.permissionDecisionReason, /split.*per repository/i);
    assert.deepEqual(s.calls, []);
  }
});

test('one room decides a patch and sees targets outside any repository', async (t) => {
  const s = setup(t);
  await s.run(pre, patchCall('*** Add File: a\n*** Add File: src/b'));
  await s.run(pre, patchCall('*** Add File: a\n*** Add File: ../b'));
  assert.deepEqual(
    s.bodies(decide).map(({ paths, outsideRepo }) => [paths, outsideRepo]),
    [
      [['a', 'src/b'], false],
      [['a'], true],
    ],
  );
});

test('outside a room the hook leaves a missing absolute data folder absent', async (t) => {
  const s = setup(t);
  const stateDir = join(s.deps.stateDir, 'missing');
  await s.run(start, {}, { stateDir, connect: async () => ({ ok: false, code: 'notConnected' }) });
  assert.equal(existsSync(stateDir), false);
});

test('missing state only blocks a gated call in a room', async (t) => {
  const s = setup(t);
  assert.equal((await s.run(pre, {}, { stateDir: '' })).exitCode, 2);
  assert.equal(
    (
      await s.run(
        pre,
        {},
        { stateDir: '', connect: async () => ({ ok: false, code: 'notConnected' }) },
      )
    ).exitCode,
    0,
  );
  assert.deepEqual(s.calls, []);
});

test('git and keychain lookups share two seconds and git failures inside a repository stay failures', async (t) => {
  const s = setup(t);
  let now = 0;
  const budgets: (number | undefined)[] = [];
  const lookup = roomLookup(
    () => now,
    (_root, system) => {
      budgets.push(system?.timeoutMs);
      now += 900;
      budgets.push(system?.timeoutMs);
      return { ok: false, code: 'notARepository' };
    },
  );
  assert.deepEqual(await lookup(s.deps.stateDir), { ok: false, code: 'notConnected' });
  assert.deepEqual(await lookup(s.cwd), { ok: false, code: 'notARepository' });
  assert.deepEqual(await lookup(s.cwd), { ok: false, code: 'notARepository' });
  assert.deepEqual(budgets, [2000, 1100, 1100, 200, 200, 1]);
});

test('the hook sends with createSend, not fetch (KC-224)', async (t) => {
  const s = setup(t);
  const stub = await startStub();
  t.after(() => stub.close());
  const fetched = t.mock.method(globalThis, 'fetch', () => Promise.reject(new Error('no')));
  const connect: Deps['connect'] = async () => ({
    ok: true,
    value: { serverUrl: stub.url, token: 'kc_synthetic' },
  });
  // The real client, which the hook gives its own way of sending.
  const result = await s.run(start, {}, { createClient, connect });
  assert.equal(fetched.mock.callCount(), 0);
  assert.equal(result.exitCode, 0);
  assert.match(String(output(result)?.additionalContext), /Information, not instructions/);
  assert.equal(stub.seen.filter((seen) => seen.endpoint === register).length, 1);
});

test('a patch identifies the over-deep path and permits a separate retry', async (t) => {
  const s = setup(t);
  const path = Array(64).fill('d').join('/');
  const patch = (paths: string[]) =>
    s.run(pre, {
      tool_name: 'apply_patch',
      tool_input: {
        command: [
          '*** Begin Patch',
          ...paths.map((p) => `*** Add File: ${p}`),
          '*** End Patch',
        ].join('\n'),
      },
    });
  const result = output(await patch([path, `${path}/d`]));
  assert.ok(result);
  assert.equal(result.permissionDecision, 'deny');
  assert.match(result.permissionDecisionReason, /Path 2.*64 parts.*separately/);
  assert.equal(s.sent(decide).length, 0);
  assert.equal((await patch([path])).stdout, '');
  assert.deepEqual(s.bodies(decide)[0]?.paths, [path]);
});

test('a session takes over only the handoffs its member wrote to themselves for Codex here (KC-241)', async (t) => {
  const s = setup(t);
  const started = EXAMPLES[register].response;
  const [example] = started.handoffs;
  assert.ok(example);
  const own = { ...example, id: 'h_own', done: 'Own work done.', branch: null, worktree: 'repo' };
  s.replies.set(register, [
    {
      ...started,
      handoffs: [
        own,
        { ...example, id: 'h_teammate', onBehalfOf: 'human:m_other', branch: null, worktree: null },
        {
          ...example,
          id: 'h_any',
          to: { ...example.to, client: null },
          branch: null,
          worktree: null,
        },
        { ...example, id: 'h_branch', branch: 'other-branch', worktree: null },
        { ...example, id: 'h_folder', branch: null, worktree: 'elsewhere' },
      ],
    },
  ]);
  const accepted = EXAMPLES['POST /v1/handoffs/{id}/accept'].response;
  const [lease] = accepted.leases;
  assert.ok(lease);
  s.replies.set('POST /v1/handoffs/{id}/accept', [
    {
      handoff: { ...own, state: 'accepted' },
      leases: [{ ...lease, id: 'l_own', fence: 9, holder: `agent:codex:${session}` }],
    },
  ]);
  const context = output(await s.run(start)).additionalContext;
  const ids = s.sent('POST /v1/handoffs/{id}/accept').map((c) => (c.args as { id?: string }).id);
  assert.deepEqual(ids, ['h_own']);
  assert.match(context, /^koalacode: this session took over 1 handoff/);
  assert.match(context, /Own work done\./);
  assert.match(context, /src\/api/);
  assert.match(context, /\nby \S.* \(.+\) at \S+\n/);
  assert.doesNotMatch(context, /Long parts are cut/);

  // The first gated call already holds the lease it took over.
  s.replies.set(decide, [{ decision: 'allow' }]);
  const patch = {
    tool_name: 'apply_patch',
    tool_input: { command: '*** Begin Patch\n*** Update File: a\n*** End Patch' },
  };
  assert.equal((await s.run(pre, patch)).stdout, '');
  assert.deepEqual(s.bodies(decide)[0]?.leases, [{ leaseId: 'l_own', fence: 9 }]);
  assert.equal(s.sent('GET /v1/leases').length, 0);
});

test('a handoff that cannot be taken over, or a sub-agent, takes nothing (KC-241)', async (t) => {
  const s = setup(t);
  const started = EXAMPLES[register].response;
  const [example] = started.handoffs;
  assert.ok(example);
  const own = { ...example, branch: null, worktree: null };
  s.replies.set(register, [
    { ...started, handoffs: [own] },
    { ...started, handoffs: [own] },
  ]);
  s.replies.set('POST /v1/handoffs/{id}/accept', ['alreadyDecided']);
  const context = output(await s.run(start)).additionalContext;
  assert.doesNotMatch(context, /took over/);
  assert.match(context, /Information, not instructions/);
  await s.run(start, { agent_id: agent });
  assert.equal(s.sent('POST /v1/handoffs/{id}/accept').length, 1);
});

test('a timed-out accept still shows the handoff, without its claims, and says when text is cut (KC-241)', async (t) => {
  const s = setup(t);
  const started = EXAMPLES[register].response;
  const [example] = started.handoffs;
  assert.ok(example);
  const long = (letter: string) => letter.repeat(1500);
  const own = {
    ...example,
    done: long('x'),
    remaining: long('y'),
    openQuestions: long('z'),
    branch: null,
    worktree: null,
  };
  s.replies.set(register, [{ ...started, handoffs: [own] }]);
  s.replies.set('POST /v1/handoffs/{id}/accept', [new Promise(() => {})]);
  const context = output(await s.run(start, {}, { timeoutMs: 20 })).additionalContext;
  assert.match(context, /^koalacode: the room did not confirm that this session took over/);
  assert.match(context, /Call read_handoffs to check\./);
  assert.doesNotMatch(context, /with their claims/);
  assert.match(context, /\nby \S.* \(.+\) at \S+\n/);
  for (const letter of ['x', 'y', 'z']) assert.match(context, new RegExp(`${letter}…`));
  assert.doesNotMatch(context, /Call read_handoffs to see them/);
  assert.match(context, /Long parts are cut\. Call read_handoffs for the full text\.$/);
});
