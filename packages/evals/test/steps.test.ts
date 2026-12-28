/**
 * KC-250. The step kinds and checks the scenario suite added: codex hooks, `koala` and MCP steps,
 * kept values, answer fields, and members who never join. In-memory fakes, no process or server.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  at,
  type Drivers,
  fill,
  parseScenario,
  placeholders,
  readCodexHook,
  readMcpResult,
  runScenario,
  same,
  validateScenario,
} from '../src/index.ts';

// biome-ignore lint/suspicious/noExplicitAny: tests build and break documents freely.
type Loose = any;

const out = (stdout: string, exitCode: number | null = 0) => ({ exitCode, stdout, stderr: '' });

test('placeholders are found once each, filled, or named when missing', () => {
  const value = { a: '{{x}} and {{member:ana}}', b: ['{{x}}'], c: 1 };
  assert.deepEqual(placeholders(value), ['x', 'member:ana']);
  assert.deepEqual(fill(value, { x: '1', 'member:ana': 'm_1' }), {
    ok: true,
    value: { a: '1 and m_1', b: ['1'], c: 1 },
  });
  assert.deepEqual(fill(value, { x: '1' }), { ok: false, missing: 'member:ana' });
  assert.deepEqual(placeholders('{x} {{1x}} {{ x }}'), []);
});

test('a JSON pointer reads exactly one place, and equality is deep and exact', () => {
  const doc = { a: [{ 'b/c': 1, '~': 2 }], n: null };
  assert.equal(at(doc, '/a/0/b~1c'), 1);
  assert.equal(at(doc, '/a/0/~0'), 2);
  assert.equal(at(doc, '/n'), null);
  assert.equal(at(doc, '/a/01'), undefined);
  assert.equal(at(doc, '/missing'), undefined);
  assert.equal(at(doc, 'a'), undefined);
  assert.equal(at(doc, '/toString'), undefined);
  assert.equal(same({ a: [1, { b: true }] }, { a: [1, { b: true }] }), true);
  assert.equal(same({ a: 1, b: 2 }, { a: 1 }), false);
  assert.equal(same('1', 1), false);
  assert.equal(same(null, false), false);
  assert.equal(same([1, 2], [1]), false);
});

test('a codex hook is read by its own rules', () => {
  assert.deepEqual(readCodexHook(out('')), { ok: true, value: 'allow' });
  assert.deepEqual(readCodexHook(out('', 2)), { ok: true, value: 'deny' });
  assert.deepEqual(readCodexHook(out('{"decision":"block","reason":"x"}')), {
    ok: true,
    value: 'deny',
  });
  const deny = { hookSpecificOutput: { permissionDecision: 'deny' } };
  assert.deepEqual(readCodexHook(out(JSON.stringify(deny))), { ok: true, value: 'deny' });
  const asked = { hookSpecificOutput: { decision: { behavior: 'deny' } } };
  assert.deepEqual(readCodexHook(out(JSON.stringify(asked))), { ok: true, value: 'deny' });
  const rewrite = { hookSpecificOutput: { permissionDecision: 'allow', updatedInput: {} } };
  assert.deepEqual(readCodexHook(out(JSON.stringify(rewrite))), { ok: true, value: 'allow' });
  // koalacode never answers a plain `allow`, a crash is never an `allow`, and nothing is guessed.
  const errors = [
    out('', 1),
    out('', null),
    out('not json'),
    out('{"continue":false}'),
    out('{"decision":"approve"}'),
    out(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'allow' } })),
    out(JSON.stringify({ hookSpecificOutput: { decision: { behavior: 'allow' } } })),
    out(JSON.stringify({ hookSpecificOutput: 'x' })),
  ];
  for (const each of errors)
    assert.deepEqual(readCodexHook(each), { ok: false, code: 'hookError' });
});

test('an MCP result is allowed, or refused with the code its text ends in', () => {
  const text = (t: string, isError?: boolean) => ({
    content: [{ type: 'text', text: t }],
    isError,
  });
  assert.deepEqual(readMcpResult(text('fine')), {
    ok: true,
    value: { decision: 'allow', code: null, text: 'fine' },
  });
  assert.deepEqual(readMcpResult(text('No. (roleDenied)\nNext: ask', true)), {
    ok: true,
    value: { decision: 'deny', code: 'roleDenied', text: 'No. (roleDenied)\nNext: ask' },
  });
  for (const bad of [null, {}, { content: [] }, { content: [{}] }, text('No code', true)]) {
    assert.deepEqual(readMcpResult(bad), { ok: false, code: 'hookError' });
  }
});

/** A small scenario with each new step kind. */
function base(): Loose {
  const text = readFileSync(new URL('../scenarios/lease-race.json', import.meta.url), 'utf8');
  const parsed = parseScenario(text);
  assert.ok(parsed.ok);
  const doc: Loose = structuredClone(parsed.value);
  doc.steps = [
    {
      id: 'claim',
      kind: 'mcp',
      client: 'ana-claude',
      tool: 'claim_paths',
      args: { globs: ['src/**'] },
      expect: { decision: 'allow', present: ['src/**'], events: [] },
      save: { lease: '(l_[A-Za-z0-9_-]+)' },
    },
    {
      id: 'status',
      kind: 'cli',
      member: 'sam',
      args: ['status', '{{lease}}', '{{member:ana}}'],
      expect: {
        decision: 'allow',
        body: { '/lease': '{{lease}}' },
        absent: ['SECRET'],
        events: [],
      },
      save: { owner: '/owner' },
    },
    {
      id: 'release',
      kind: 'api',
      member: 'ana',
      method: 'DELETE',
      path: '/v1/leases/{{lease}}',
      expect: { decision: 'deny', code: 'notFound', events: [] },
    },
  ];
  return doc;
}

interface Seen {
  mcp: unknown[];
  cli: unknown[];
  api: unknown[];
}

function drivers(change: Partial<{ mcpText: string; cliOut: string; cliExit: number }> = {}) {
  const seen: Seen = { mcp: [], cli: [], api: [] };
  const d: Drivers = {
    server: {
      setup: async () => ({ ran: true, memberIds: { ana: 'm_1', sam: 'm_2' } }),
      request: async (_as, request) => {
        seen.api.push(request);
        return { ran: true, code: 'notFound', body: { error: { code: 'notFound' } } };
      },
      events: async () => ({ ran: true, events: [] }),
      close: async () => {},
    },
    client: { hook: async () => ({ ran: true, ...out('') }) },
    cli: {
      run: async (member, args) => {
        seen.cli.push([member, ...args]);
        const stdout = change.cliOut ?? '{"lease":"l_abc","owner":"m_1"}';
        return { ran: true, ...out(stdout, change.cliExit ?? 0) };
      },
    },
    mcp: {
      call: async (client, tool, args) => {
        seen.mcp.push([client.name, tool, args]);
        const text = change.mcpText ?? 'id: l_abc\nglobs: ["src/**"]';
        return { ran: true, result: { content: [{ type: 'text', text }] } };
      },
    },
  };
  return { d, seen };
}

test('kept values and member ids fill later steps, and answers are checked field by field', async () => {
  const doc = base();
  assert.equal(validateScenario(doc).ok, true);
  const { d, seen } = drivers();
  const report = await runScenario(doc, d);
  assert.equal(report.status, 'passed', report.reason);
  assert.deepEqual(seen.mcp, [['ana-claude', 'claim_paths', { globs: ['src/**'] }]]);
  assert.deepEqual(seen.cli, [['sam', 'status', 'l_abc', 'm_1']]);
  assert.deepEqual(seen.api, [{ method: 'DELETE', path: '/v1/leases/l_abc' }]);
});

test('a wrong field, a missing text, a canary or nothing to keep fails the step', async () => {
  const cases: [Partial<Parameters<typeof drivers>[0]>, RegExp][] = [
    [{ cliOut: '{"lease":"l_other","owner":"m_1"}' }, /answer \/lease: expected "l_abc"/],
    [{ cliOut: '{"lease":"l_abc","owner":"m_1","x":"SECRET"}' }, /canary SECRET/],
    [{ cliOut: '{"lease":"l_abc"}' }, /nothing to keep as owner/],
    [{ cliOut: 'plain text' }, /not JSON/],
    [{ mcpText: 'nothing here, src/**' }, /nothing to keep as lease/],
    [{ mcpText: 'id: l_abc' }, /does not hold "src\/\*\*"/],
    [{ cliOut: '{"code":"roleDenied"}', cliExit: 1 }, /expected allow, got deny roleDenied/],
    [{ cliOut: 'crash', cliExit: 1 }, /without a JSON error/],
  ];
  for (const [change, reason] of cases) {
    const report = await runScenario(base(), drivers(change).d);
    assert.equal(report.status, 'failed', String(reason));
    assert.match(report.reason, reason);
  }
});

test('a step whose driver is missing is not run, never passed', async () => {
  for (const missing of ['cli', 'mcp'] as const) {
    const { d } = drivers();
    delete d[missing];
    const doc = base();
    if (missing === 'cli') {
      doc.steps = [
        { ...doc.steps[1], args: ['status'], expect: { decision: 'allow', events: [] } },
      ];
      delete doc.steps[0].save;
    }
    const report = await runScenario(doc, d);
    assert.equal(report.status, 'not_run');
    assert.match(report.reason, missing === 'cli' ? /koala command/ : /MCP server/);
  }
});

test('the new step fields are validated strictly', () => {
  const refuses = (change: (s: Loose) => void, code: string, where: string) => {
    const doc = base();
    change(doc);
    assert.deepEqual(validateScenario(doc), { ok: false, code, at: where });
  };
  refuses((s) => s.steps[1].args.push('--json'), 'badValue', '$.steps[1].args');
  refuses((s) => (s.steps[1].args = []), 'badValue', '$.steps[1].args');
  refuses(
    (s) => (s.steps[0].args.koala_session_id = 's'),
    'badValue',
    '$.steps[0].args.koala_session_id',
  );
  refuses((s) => (s.steps[0].tool = 'Claim'), 'badValue', '$.steps[0].tool');
  refuses((s) => (s.steps[0].save = { lease: 'l_[a-z]+' }), 'badValue', '$.steps[0].save.lease');
  refuses((s) => (s.steps[0].save = {}), 'badValue', '$.steps[0].save');
  refuses((s) => (s.steps[1].save = { owner: 'owner' }), 'badValue', '$.steps[1].save.owner');
  refuses((s) => (s.steps[1].expect.body = { lease: 1 }), 'badValue', '$.steps[1].expect.body');
  refuses((s) => (s.steps[1].expect.decision = 'deny'), 'missingField', '$.steps[1].expect.code');
  refuses((s) => s.steps.reverse(), 'unknownReference', '$.steps[0]');
  refuses((s) => (s.steps[1].args[2] = '{{member:zed}}'), 'unknownReference', '$.steps[1]');
  refuses((s) => (s.steps[1].member = 'zed'), 'unknownReference', '$.steps[1].member');
  refuses((s) => (s.steps[0].expect.body = { '/x': 1 }), 'unknownField', '$.steps[0].expect.body');
  refuses((s) => (s.steps[1].fixture = 'x/y.json'), 'unknownField', '$.steps[1].fixture');
});

test('a member who never joins is declared, but nothing acts as them', () => {
  const refuses = (change: (s: Loose) => void, code: string, where: string) => {
    const doc = base();
    change(doc);
    assert.deepEqual(validateScenario(doc), { ok: false, code, at: where });
  };
  const doc = base();
  doc.room.members.push({ name: 'kim', role: 'viewer', joins: false });
  doc.steps[1].args.push('{{member:kim}}');
  assert.equal(validateScenario(doc).ok, true);
  refuses((s) => (s.room.members[0].joins = false), 'badValue', '$.room.members[0].joins');
  refuses((s) => (s.room.members[1].joins = true), 'badValue', '$.room.members[1].joins');
  refuses((s) => (s.room.members[1].joins = false), 'badValue', '$.clients[1].member');
  refuses(
    (s) => {
      s.room.members.push({ name: 'kim', role: 'viewer', joins: false });
      s.steps[1].member = 'kim';
    },
    'badValue',
    '$.steps[1].member',
  );
});
