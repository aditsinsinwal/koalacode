/**
 * KC-250. Drivers that run a scenario against the real thing: a room server started in this process
 * on loopback, with a store and a clock of its own, and the clients through their entry points.
 *
 * - `koala` runs in this process through the CLI's `run`, in the member's own temporary home and
 *   repository (`packages/cli/test/sandbox.ts`).
 * - Each hook runs as a child process from the generated file that Claude Code or Codex would start,
 *   with the payload on stdin.
 * - The MCP server runs as a child process from its executable, in the member's repository.
 *
 * Purity: I/O. Writes only inside its own temporary folders, and listens and connects on loopback.
 * Reads: the generated hook files, the evals fixtures and what it wrote itself. Nothing here starts
 * `claude` or `codex`, and no keychain tool is on any PATH it gives, so tokens are kept in files.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_VERSION, type RoomEvent } from '@koalacode/core';
import { run as koala } from '../../cli/src/cli.ts';
import { loadConnection } from '../../cli/src/config/index.ts';
import { type Sandbox, sandbox } from '../../cli/test/sandbox.ts';
import { type RunningServer, startServer } from '../../server/src/index.ts';
import type {
  Answer,
  CliDriver,
  ClientDriver,
  Drivers,
  HookOutput,
  McpDriver,
  Scenario,
  ScenarioClient,
  ScenarioRoom,
  ServerDriver,
} from '../src/index.ts';

const packages = join(import.meta.dirname, '..', '..');
/** The files Claude Code and Codex start for a hook (D-128). */
const HOOK_ENTRY = {
  'claude-code': join(packages, 'adapter-claude-code', 'plugin', 'hooks', 'koala-hook.mjs'),
  codex: join(packages, 'adapter-codex', 'bin', 'koalacode-codex-hook.mjs'),
} as const;
const MCP_ENTRY = join(packages, 'mcp', 'src', 'main.ts');
const FIXTURES = join(import.meta.dirname, '..', 'fixtures');

/** Milliseconds any one child process, command or request may take. A good run needs far less. */
export const CHILD_MS = 15_000;

/** Puts the fixture's fields under the step's, as the loader does for `fixture` (D-201, KC-250). */
export function withFixtures(scenario: unknown): unknown {
  if (typeof scenario !== 'object' || scenario === null) return scenario;
  const { steps, clients } = scenario as { steps?: unknown; clients?: unknown };
  if (!Array.isArray(steps) || !Array.isArray(clients)) return scenario;
  const kinds = new Map<unknown, { client: unknown; sessionId: unknown }>(
    clients.map((c: { name?: unknown; client: unknown; sessionId: unknown }) => [c.name, c]),
  );
  return {
    ...scenario,
    steps: steps.map((step: Record<string, unknown>) => {
      if (step['kind'] !== 'hook' || typeof step['fixture'] !== 'string') return step;
      const client = kinds.get(step['client']);
      if (client === undefined || typeof client.client !== 'string') return step;
      if (!/^[A-Za-z]+\/[a-z0-9_-]+\.json$/.test(step['fixture'])) return step;
      const file = join(FIXTURES, client.client, step['fixture']);
      const base = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      const payload = { ...base, session_id: client.sessionId };
      return { ...step, payload: { ...payload, ...(step['payload'] as object) } };
    }),
  };
}

interface Member {
  box: Sandbox;
  token: string;
  id: string;
}

/** Waits for a child process, which is killed after `CHILD_MS`. */
function finished(child: ChildProcess, input: string): Promise<HookOutput> {
  return new Promise((done) => {
    const output: HookOutput = { exitCode: null, stdout: '', stderr: '' };
    const timer = setTimeout(() => child.kill('SIGKILL'), CHILD_MS);
    child.stdout?.setEncoding('utf8').on('data', (part: string) => {
      output.stdout += part;
    });
    child.stderr?.setEncoding('utf8').on('data', (part: string) => {
      output.stderr += part;
    });
    child.on('error', () => {});
    child.stdin?.on('error', () => {});
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ ...output, exitCode: code });
    });
    child.stdin?.end(input);
  });
}

/** The world one scenario runs in. `drivers.server.close` removes all of it. */
export function liveDrivers(): Drivers & { log: () => string[] } {
  const folder = mkdtempSync(join(tmpdir(), 'kc250-'));
  const file = join(folder, 'room.db');
  const members = new Map<string, Member>();
  const boxes: Sandbox[] = [];
  /** How far the room's clock is ahead of this computer's. */
  let aheadMs = 0;
  let server: RunningServer | undefined;
  let port = 0;
  let owner: Member | undefined;
  const log: string[] = [];

  async function start(): Promise<Answer<object>> {
    const started = await startServer({
      file,
      port,
      clock: () => new Date(Date.now() + aheadMs),
    });
    if (!started.ok) throw new Error(`the server did not start: ${started.code}`);
    server = started.value;
    port = Number(new URL(server.url).port);
    return { ran: true };
  }

  async function cli(box: Sandbox, args: readonly string[]): Promise<HookOutput> {
    let stdout = '';
    let stderr = '';
    const exitCode = await koala([...args, '--json'], {
      cwd: box.repo,
      env: box.env,
      // A person at their own terminal, who says yes when `koala approve` or `deny` asks (#131).
      ask: async () => 'yes',
      timeoutMs: CHILD_MS,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    });
    return { exitCode, stdout, stderr };
  }

  function memberOf(name: string): Member {
    const found = members.get(name);
    if (found === undefined) throw new Error(`no member ${name}`);
    return found;
  }

  async function http(
    token: string,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: unknown }> {
    if (server === undefined) throw new Error('the server is not running');
    const response = await fetch(server.url + path, {
      method,
      headers: {
        'Koala-Version': API_VERSION,
        'Koala-Client': 'cli',
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      signal: AbortSignal.timeout(CHILD_MS),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: JSON.parse(await response.text()) };
  }

  const serverDriver: ServerDriver = {
    async setup(room: ScenarioRoom, clients: readonly ScenarioClient[]) {
      await start();
      if (server?.setupCode == null) throw new Error('the new server has no setup code');
      const { settings } = room;
      const first = room.members.find((m) => m.role === 'owner');
      if (first === undefined) throw new Error('the room has no owner');
      const others = room.members.filter((m) => m !== first);
      const ownerBox = sandbox();
      boxes.push(ownerBox);
      const keep = (r: { keep: string; days?: number }) =>
        r.keep === 'days' ? String(r.days) : r.keep;
      const args = [
        'init',
        ...['--server', server.url, '--setup-code', server.setupCode],
        ...['--name', settings.roomName, '--owner', first.name],
        ...[
          '--retention',
          `${keep(settings.retention.events)},${keep(settings.retention.content)}`,
        ],
        ...['--fail-mode', settings.failMode],
        ...['--protected-paths', settings.protectedPaths.join(',') || 'none'],
        ...['--approval-policy', JSON.stringify(settings.approvalPolicy)],
        ...(others.length === 0
          ? []
          : ['--members', others.map((m) => `${m.name}:${m.role}`).join(',')]),
      ];
      const created = await cli(ownerBox, args);
      if (created.exitCode !== 0) throw new Error(`koala init failed: ${created.stdout}`);
      const { invites } = JSON.parse(created.stdout) as {
        invites: { name: string; link: string }[];
      };
      const joined = new Map<string, Sandbox>([[first.name, ownerBox]]);
      for (const other of others) {
        if (other.joins === false) continue;
        const box = sandbox();
        boxes.push(box);
        const link = invites.find((i) => i.name === other.name)?.link;
        if (link === undefined) throw new Error(`koala init gave no invite for ${other.name}`);
        const answer = await cli(box, ['join', link, '--yes']);
        if (answer.exitCode !== 0) throw new Error(`koala join failed: ${answer.stdout}`);
        joined.set(other.name, box);
      }
      for (const [name, box] of joined) {
        const saved = loadConnection(box.repo, { env: box.env, platform: process.platform });
        if (!saved.ok) throw new Error(`no connection saved for ${name}: ${saved.code}`);
        mkdirSync(join(box.root, 'plugin-data'));
        writeFileSync(join(box.root, 'transcript.jsonl'), '');
        members.set(name, { box, token: saved.value.token, id: saved.value.member.id });
      }
      owner = memberOf(first.name);
      // `koala init` takes the suggested brief budget. A scenario that wants another sets it here.
      const now = await http(owner.token, 'GET', '/v1/settings');
      const budget = (now.body as { briefTokenBudget?: unknown }).briefTokenBudget;
      if (budget !== settings.briefTokenBudget) {
        const body = { briefTokenBudget: settings.briefTokenBudget };
        const changed = await http(owner.token, 'PATCH', '/v1/settings', body);
        if (changed.status !== 200) throw new Error('the brief budget could not be set');
      }
      for (const c of clients) memberOf(c.member);
      const memberIds = Object.fromEntries([...members].map(([name, m]) => [name, m.id]));
      const listed = await http(owner.token, 'GET', '/v1/members');
      const items = (listed.body as { items?: { id: string; name: string }[] }).items ?? [];
      for (const other of others) {
        if (other.joins !== false) continue;
        const id = items.find((m) => m.name === other.name)?.id;
        if (id === undefined) throw new Error(`no member id for ${other.name}`);
        memberIds[other.name] = id;
      }
      return { ran: true, memberIds };
    },

    async request(as, { method, path, body }) {
      const headers: Record<string, string> = {};
      let who: Member;
      if ('client' in as) {
        who = memberOf(as.client.member);
        headers['Koala-Client'] = as.client.client;
        headers['Koala-Session'] = as.client.sessionId;
      } else who = memberOf(as.member);
      const answer = await http(who.token, method, path, body, headers);
      if (process.env['KC_SCENARIO_DEBUG'])
        log.push(`api ${method} ${path}: ${JSON.stringify(answer)}`);
      const error = (answer.body as { error?: { code?: unknown } }).error;
      const code = answer.status === 200 ? null : String(error?.code ?? answer.status);
      return { ran: true, code, body: answer.body };
    },

    async events(after) {
      if (owner === undefined) throw new Error('no room yet');
      const events: RoomEvent[] = [];
      let last = after;
      for (;;) {
        const query = last === null ? '?limit=100' : `?limit=100&after=${last}`;
        const answer = await http(owner.token, 'GET', `/v1/events${query}`);
        if (answer.status !== 200)
          throw new Error(`GET /v1/events: ${JSON.stringify(answer.body)}`);
        const page = answer.body as { items: RoomEvent[]; more: boolean };
        events.push(...page.items);
        last = page.items.at(-1)?.event_id ?? last;
        if (!page.more || page.items.length === 0) break;
      }
      if (process.env['KC_SCENARIO_DEBUG']) {
        for (const e of events) {
          log.push(`${e.kind} ${e.actor_id} ${e.on_behalf_of} ${JSON.stringify(e.data)}`);
        }
      }
      return { ran: true, events };
    },

    async advanceTime(seconds) {
      aheadMs += seconds * 1000;
      return { ran: true };
    },

    async stop() {
      await server?.close();
      server = undefined;
      return { ran: true };
    },

    start,

    async close() {
      try {
        await server?.close();
      } finally {
        for (const box of boxes) box.remove();
        rmSync(folder, { recursive: true, force: true });
      }
    },
  };

  /** What a member's machine puts in place of the fixtures' made-up folders. */
  function localPayload(box: Sandbox, payload: Record<string, unknown>): string {
    const placed = { ...payload };
    if (placed['cwd'] === 'synthetic-cwd') placed['cwd'] = box.repo;
    return JSON.stringify(placed)
      .replaceAll('/tmp/example/repo', box.repo)
      .replaceAll('/tmp/example/', `${box.root}/`);
  }

  const clientDriver: ClientDriver = {
    async hook(client, payload) {
      const { box } = memberOf(client.member);
      const event = String(payload['hook_event_name']);
      const env: NodeJS.ProcessEnv = {
        ...box.env,
        NODE_OPTIONS: process.env['NODE_OPTIONS'],
        ...(client.client === 'claude-code'
          ? { CLAUDE_PLUGIN_DATA: join(box.root, 'plugin-data'), CLAUDE_PROJECT_DIR: box.repo }
          : {}),
      };
      const child = spawn(process.execPath, [HOOK_ENTRY[client.client], event], {
        cwd: box.repo,
        env,
      });
      const output = await finished(child, localPayload(box, payload));
      if (process.env['KC_SCENARIO_DEBUG']) log.push(`hook ${event}: ${JSON.stringify(output)}`);
      return { ran: true, ...output };
    },
  };

  const cliDriver: CliDriver = {
    async run(member, args) {
      const output = await cli(memberOf(member).box, args);
      if (process.env['KC_SCENARIO_DEBUG']) log.push(`cli ${args[0]}: ${JSON.stringify(output)}`);
      return { ran: true, ...output };
    },
  };

  const mcpDriver: McpDriver = {
    async call(client, tool, args) {
      const { box } = memberOf(client.member);
      const env: NodeJS.ProcessEnv = {
        ...box.env,
        NODE_OPTIONS: process.env['NODE_OPTIONS'],
        ...(client.client === 'claude-code'
          ? { CLAUDECODE: '1', CLAUDE_PROJECT_DIR: box.repo }
          : { KOALA_CLIENT: 'codex' }),
      };
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MCP_ENTRY], {
        cwd: box.repo,
        env,
      });
      // As the PreToolUse hook rewrites the input of koalacode's own tools.
      const identified = { ...args, koala_session_id: client.sessionId };
      const messages = [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: tool, arguments: identified },
        },
      ];
      const output = await finished(child, messages.map((m) => `${JSON.stringify(m)}\n`).join(''));
      const answers = output.stdout
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as { id?: unknown; result?: unknown });
      const answer = answers.find((a) => a.id === 2);
      if (process.env['KC_SCENARIO_DEBUG']) log.push(`mcp ${tool}: ${JSON.stringify(answer)}`);
      if (answer === undefined) {
        throw new Error(`the MCP server gave no answer (exit ${output.exitCode})`);
      }
      return { ran: true, result: answer.result };
    },
  };

  return {
    server: serverDriver,
    client: clientDriver,
    cli: cliDriver,
    mcp: mcpDriver,
    log: () => log,
  };
}

export type { Scenario };
