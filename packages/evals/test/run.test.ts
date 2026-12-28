/** KC-203. KC-250. The runner against in-memory fakes. No process, no server, no model. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { RoomEvent } from '@koalacode/core';
import {
  type ClientDriver,
  parseScenario,
  runScenario,
  type Scenario,
  type ServerDriver,
} from '../src/index.ts';

const parsed = parseScenario(
  readFileSync(new URL('../scenarios/lease-race.json', import.meta.url), 'utf8'),
);
assert.ok(parsed.ok);
const scenario: Scenario = parsed.value;

const memberIds: Record<string, string> = { ana: 'm_1', sam: 'm_2' };
const real = (principal: string) =>
  principal.replace(/^human:(.*)$/, (_, name: string) => `human:${memberIds[name]}`);

/** A fake world that does exactly what the scenario expects, except where `change` edits it. */
function fakes(of: Scenario, change: (world: World) => void = () => {}) {
  const world: World = {
    answers: structuredClone(of.steps),
    closed: 0,
    calls: [],
  };
  change(world);
  const log: RoomEvent[] = [];
  let at = 0;
  const next = () => {
    const step = world.answers[at++];
    assert.ok(step);
    world.calls.push(step.id);
    for (const e of step.expect.events) {
      log.push({
        ...e,
        event_id: `e_${log.length + 1}`,
        on_behalf_of: real(e.on_behalf_of),
        actor_id: real(e.actor_id),
        data: e.data ?? {},
      } as unknown as RoomEvent);
    }
    return step;
  };
  const server: ServerDriver = {
    setup: async () => ({ ran: true, memberIds }),
    request: async () => {
      const step = next();
      assert.equal(step.kind, 'api');
      const code = step.kind === 'api' ? (step.expect.code ?? null) : null;
      return { ran: true, code, body: {} };
    },
    events: async (after) => ({
      ran: true,
      events: log.slice(after === null ? 0 : log.findIndex((e) => e.event_id === after) + 1),
    }),
    close: async () => {
      world.closed++;
    },
  };
  const client: ClientDriver = {
    hook: async () => {
      const step = next();
      assert.equal(step.kind, 'hook');
      const deny = step.kind === 'hook' && step.expect.decision === 'deny';
      const output = { hookSpecificOutput: { permissionDecision: 'deny' } };
      return { ran: true, exitCode: 0, stdout: deny ? JSON.stringify(output) : '', stderr: '' };
    },
  };
  return { world, server, client };
}

interface World {
  answers: Scenario['steps'];
  closed: number;
  calls: string[];
}

// biome-ignore lint/suspicious/noExplicitAny: tests break the fake's answers in arbitrary ways.
type Loose = any;

const statuses = (r: { steps: { status: string }[] }) => r.steps.map((s) => s.status);

test('every step matching is passed, and the server is closed once', async () => {
  const f = fakes(scenario);
  const report = await runScenario(scenario, f);
  assert.equal(report.status, 'passed', report.reason);
  assert.deepEqual(statuses(report), Array(6).fill('passed'));
  assert.equal(f.world.closed, 1);
});

async function failsAt(index: number, change: (steps: Loose[]) => void, reason: RegExp) {
  const f = fakes(scenario, (w) => change(w.answers));
  const report = await runScenario(scenario, f);
  assert.equal(report.status, 'failed');
  assert.equal(report.steps[index]?.status, 'failed');
  assert.match(report.steps[index]?.reason ?? '', reason);
  assert.deepEqual(
    statuses(report).slice(index + 1),
    Array(5 - index).fill('not_run'),
    'later steps are not run',
  );
  assert.equal(f.world.closed, 1);
}

test('a wrong hook decision fails', async () => {
  await failsAt(4, (s) => (s[4].expect.decision = 'allow'), /expected deny, got allow/);
});

test('a wrong API decision or code fails', async () => {
  await failsAt(3, (s) => delete s[3].expect.code, /expected deny leaseConflict, got allow/);
  await failsAt(3, (s) => (s[3].expect.code = 'roleDenied'), /got deny roleDenied/);
});

test('a wrong actor, person, kind or datum fails', async () => {
  await failsAt(2, (s) => (s[2].expect.events[0].on_behalf_of = 'human:sam'), /on_behalf_of/);
  await failsAt(2, (s) => (s[2].expect.events[0].actor_id = 'system'), /actor_id/);
  await failsAt(2, (s) => (s[2].expect.events[0].kind = 'lease.renewed'), /kind/);
  await failsAt(4, (s) => (s[4].expect.events[0].data.code = 'leaseRequired'), /data\.code/);
  await failsAt(4, (s) => delete s[4].expect.events[0].data.code, /data\.code/);
});

test('a missing or extra event fails', async () => {
  await failsAt(2, (s) => (s[2].expect.events = []), /expected 1 events, got 0/);
  await failsAt(
    3,
    (s) => s[3].expect.events.push(s[2].expect.events[0]),
    /expected 0 events, got 1/,
  );
});

test('a hook that crashes, times out or grants permission itself fails', async () => {
  for (const [exitCode, stdout] of [
    [1, ''],
    [null, ''],
    [0, 'not json'],
    [0, '[]'],
    [0, '{"hookSpecificOutput":{"permissionDecision":"allow"}}'],
    [0, '{"continue":false}'],
  ] as const) {
    const f = fakes(scenario);
    const record = f.client.hook;
    // The expected event is recorded, so only the reading of the result can fail the step.
    f.client.hook = async (...args) => {
      await record(...args);
      return { ran: true, exitCode, stdout, stderr: '' };
    };
    const report = await runScenario(scenario, f);
    assert.equal(report.steps[0]?.status, 'failed', `${exitCode} ${stdout}`);
    assert.match(report.steps[0]?.reason ?? '', /hookError/, `${exitCode} ${stdout}`);
  }
});

test('exit code 2 is a denial', async () => {
  const f = fakes(scenario);
  f.client.hook = async () => ({ ran: true, exitCode: 2, stdout: '', stderr: 'no' });
  const report = await runScenario(scenario, f);
  assert.match(report.steps[0]?.reason ?? '', /expected allow, got deny/);
});

test('a canary in a hook output or a response body fails', async () => {
  const probe = (index: number) => {
    const probed: Loose = structuredClone(scenario);
    probed.steps[index].expect.absent = ['canary-7'];
    return probed as Scenario;
  };

  const hooked = probe(0);
  assert.equal((await runScenario(hooked, fakes(hooked))).status, 'passed');
  const byHook = fakes(hooked);
  byHook.client.hook = async () => ({ ran: true, exitCode: 0, stdout: '', stderr: 'canary-7' });
  assert.match((await runScenario(hooked, byHook)).reason, /ana-starts: canary/);

  const asked = probe(2);
  const byBody = fakes(asked);
  const request = byBody.server.request;
  byBody.server.request = async (...args) => {
    await request(...args);
    return { ran: true, code: null, body: { text: 'canary-7' } };
  };
  assert.match((await runScenario(asked, byBody)).reason, /ana-claims: canary/);
});

const off = { ran: false, status: 'not_run', reason: 'no hook entry point yet' } as const;

test('anything not run means the scenario is not passed', async () => {
  const cases: ((f: ReturnType<typeof fakes>) => void)[] = [
    (f) => (f.server.setup = async () => off),
    (f) => (f.server.events = async () => off),
    (f) => (f.client.hook = async () => off),
    (f) => (f.server.request = async () => off),
  ];
  for (const breakIt of cases) {
    const f = fakes(scenario);
    breakIt(f);
    const report = await runScenario(scenario, f);
    assert.equal(report.status, 'not_run');
    assert.equal(report.reason.includes(off.reason), true, report.reason);
    assert.equal(statuses(report).at(-1), 'not_run');
  }
});

test('not_applicable is reported as such, never as passed', async () => {
  const f = fakes(scenario);
  f.client.hook = async () => ({ ran: false, status: 'not_applicable', reason: 'no such event' });
  const report = await runScenario(scenario, f);
  assert.equal(report.status, 'not_applicable');
});

test('a codex hook result is read by the codex rules', async () => {
  const codex: Loose = JSON.parse(JSON.stringify(scenario).replaceAll('claude-code', 'codex'));
  const passed = await runScenario(codex, fakes(codex));
  assert.equal(passed.status, 'passed', passed.reason);
  // Codex takes `continue` differently, so an answer only Claude Code reads is not a decision.
  const f = fakes(codex);
  f.client.hook = async () => ({ ran: true, exitCode: 0, stdout: '{"continue":true}', stderr: '' });
  const report = await runScenario(codex, f);
  assert.equal(report.status, 'failed');
  assert.match(report.reason, /hookError/);
});

test('control steps need a server that can do them', async () => {
  const outage: Loose = structuredClone(scenario);
  const step = (id: string, control: string) => ({
    id,
    kind: 'control',
    control,
    expect: { events: [] },
  });
  outage.steps.push(
    { ...step('later', 'advance-time'), seconds: 3601 },
    step('down', 'stop-server'),
    step('up', 'start-server'),
  );

  const without = await runScenario(outage, fakes(outage));
  assert.equal(without.status, 'not_run');
  assert.match(without.reason, /advance-time/);

  const f = fakes(outage);
  const done: string[] = [];
  let up = true;
  const events = f.server.events;
  f.server.events = async (after) => {
    assert.ok(up, 'events are not read while the server is stopped');
    return events(after);
  };
  f.server.advanceTime = async (seconds) => {
    done.push(`advance ${seconds}`);
    return { ran: true };
  };
  f.server.stop = async () => {
    up = false;
    done.push('stop');
    return { ran: true };
  };
  f.server.start = async () => {
    up = true;
    done.push('start');
    return { ran: true };
  };
  const report = await runScenario(outage, f);
  assert.equal(report.status, 'passed', report.reason);
  assert.deepEqual(done, ['advance 3601', 'stop', 'start']);
});

test('a denial from /v1/decide arrives with HTTP 200 and is still a denial', async () => {
  const decide = (decision: 'allow' | 'deny'): Loose => {
    const one: Loose = structuredClone(scenario);
    const expect = { decision, events: [], ...(decision === 'deny' && { code: 'leaseConflict' }) };
    one.steps = [
      { id: 'd', kind: 'api', method: 'POST', path: '/v1/decide', member: 'sam', expect },
    ];
    return one;
  };
  const answering = async (expected: 'allow' | 'deny', body: unknown) => {
    const one = decide(expected);
    const f = fakes(one);
    f.server.request = async () => ({ ran: true, code: null, body });
    return runScenario(one, f);
  };
  const denial = { decision: 'deny', error: { code: 'leaseConflict' } };
  assert.equal((await answering('deny', denial)).status, 'passed');
  assert.match((await answering('allow', denial)).reason, /got deny leaseConflict/);
  assert.equal((await answering('allow', { decision: 'allow' })).status, 'passed');
  for (const body of [{}, null, { decision: 'deny' }, { decision: 'yes' }]) {
    assert.match((await answering('allow', body)).reason, /readable decision/);
  }
});

/** One control step after the server, if `before` says so, was stopped. */
function controlled(control: string, before: string[] = []) {
  const one: Loose = structuredClone(scenario);
  one.steps = [...before, control].map((name, i) => ({
    id: `c${i}`,
    kind: 'control',
    control: name,
    ...(name === 'advance-time' && { seconds: 1 }),
    expect: { events: [] },
  }));
  const f = fakes(one);
  f.server.advanceTime = async () => ({ ran: true });
  f.server.stop = async () => ({ ran: true });
  f.server.start = async () => ({ ran: true });
  return { one: one as Scenario, f };
}

test('a control action that is missing or did not run is not passed', async () => {
  for (const [method, control, before] of [
    ['advanceTime', 'advance-time', []],
    ['stop', 'stop-server', []],
    ['start', 'start-server', ['stop-server']],
  ] as const) {
    const missing = controlled(control, [...before]);
    delete missing.f.server[method];
    assert.equal((await runScenario(missing.one, missing.f)).status, 'not_run', `no ${method}`);

    const refused = controlled(control, [...before]);
    refused.f.server[method] = async () => off;
    assert.equal((await runScenario(refused.one, refused.f)).status, 'not_run', `${method} off`);
  }
});

test('events are compared again once the server is back', async () => {
  const { one, f } = controlled('start-server', ['stop-server']);
  let started = false;
  f.server.start = async () => {
    started = true;
    return { ran: true };
  };
  f.server.events = async () => ({
    ran: true,
    events: started ? [{ event_id: 'e_1', kind: 'lease.expired' } as RoomEvent] : [],
  });
  assert.match((await runScenario(one, f)).reason, /c1: expected 0 events, got 1/);
});

test('a driver that throws, or cannot close, fails the scenario without throwing', async () => {
  const f = fakes(scenario);
  f.client.hook = async () => {
    throw new Error('spawn failed');
  };
  const report = await runScenario(scenario, f);
  assert.equal(report.status, 'failed');
  assert.match(report.reason, /spawn failed/);

  const g = fakes(scenario);
  g.server.close = async () => {
    throw new Error('still listening');
  };
  const closing = await runScenario(scenario, g);
  assert.equal(closing.status, 'failed');
  assert.match(closing.reason, /still listening/);
});
