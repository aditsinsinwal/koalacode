/**
 * KC-220. Test support: a made-up repository, the KC-202 fixtures pointed at it, and the stub room.
 *
 * Purity: I/O. Writes only under the system temp folder and listens on loopback.
 * Reads: the fixtures in `packages/evals/fixtures/claude-code`.
 */
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { type Reply, startStub } from '../../cli/test/stub-server.ts';
import { type Deps, type HookResult, runHook } from '../src/index.ts';

export const TOKEN = 'kc_CANARY-TOKEN';
export const SESSION = 'example-session-01';
export const AGENT = 'agent-example01';
const FIXTURES = new URL('../../evals/fixtures/claude-code/', import.meta.url);

export type Payload = Record<string, unknown> & { tool_input?: Record<string, unknown> };

export async function setup(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'kc220-'));
  const repo = join(base, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/booking\n');
  const stateDir = join(base, 'state');
  const stub = await startStub();
  t.after(() => {
    stub.close();
    rmSync(base, { recursive: true, force: true });
  });

  const deps: Deps = {
    // As `main.ts` does, a folder outside any repository has no room. Every repository has this one.
    connect: async (root) =>
      existsSync(join(root, '.git'))
        ? { ok: true, value: { serverUrl: stub.url, token: TOKEN } }
        : { ok: false, code: 'notConnected' },
    env: {},
    stateDir,
    now: () => Date.parse('2027-03-04T12:31:00.000Z'),
    randomId: () => randomUUID(),
  };

  const fixture = (name: string, change: Payload = {}): Payload => {
    const text = readFileSync(new URL(`${name}.json`, FIXTURES), 'utf8');
    return { ...JSON.parse(text.replaceAll('/tmp/example/repo', repo)), ...change };
  };
  const hook = (payload: Payload, over: Partial<Deps> = {}): Promise<HookResult> =>
    runHook(String(payload['hook_event_name']), JSON.stringify(payload), { ...deps, ...over });
  const run = (name: string, change: Payload = {}, over: Partial<Deps> = {}) =>
    hook(fixture(name, change), over);

  /** Answers one endpoint with each reply in turn, then keeps giving the last. */
  const script = (endpoint: string, ...replies: Reply[]) => {
    let current: Reply | undefined;
    stub.replies.set(endpoint, {
      get status() {
        current = replies.shift() ?? current;
        return current?.status ?? 200;
      },
      get body() {
        return current?.body;
      },
    });
  };
  const sent = (endpoint: string) => stub.seen.filter((s) => s.endpoint === endpoint);
  // biome-ignore lint/suspicious/noExplicitAny: test bodies are read loosely
  const bodies = (endpoint: string): any[] => sent(endpoint).map((s) => s.body);

  /** A server nobody can reach. */
  const down: Deps['connect'] = async () => ({
    ok: true,
    value: { serverUrl: 'http://127.0.0.1:1', token: TOKEN },
  });

  /** Makes this room's server fail every request, or recover. */
  const get = stub.replies.get.bind(stub.replies);
  const outage = (on = true) => {
    stub.replies.get = on ? () => ({ status: 500, body: 'down' }) : get;
  };

  const stateFiles = (): string[] =>
    readdirSync(stateDir, { recursive: true, withFileTypes: true }).map((entry) =>
      join(entry.parentPath, entry.name),
    );

  return {
    base,
    repo,
    stateDir,
    stub,
    deps,
    fixture,
    hook,
    run,
    script,
    sent,
    bodies,
    down,
    outage,
    stateFiles,
  };
}

/** Processor time, which other load on the machine stretches far less than the clock. */
export function cpuMs(work: () => void): number {
  const started = process.cpuUsage();
  work();
  const { user, system } = process.cpuUsage(started);
  return (user + system) / 1_000;
}

export const output = (result: HookResult) =>
  result.stdout === '' ? undefined : JSON.parse(result.stdout).hookSpecificOutput;

export const denial = (code: string, params: object = {}): Reply => ({
  body: {
    decision: 'deny',
    error: { code, params, message: `Refused: ${code}.`, next: 'Do the next thing.' },
  },
});
