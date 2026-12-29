/**
 * KC-115, KC-154, KC-159, KC-161. Measures how long a person waits for the hooks, and the server's part
 * of it (D-119).
 *
 * Purity: I/O. Starts the adapters' hook commands and a room server on 127.0.0.1. Reads and writes only
 * a temporary folder, which it removes. No keychain, no other network.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { type ClientResult, createClient } from '../../packages/cli/src/client/index.ts';
import { saveConnection } from '../../packages/cli/src/config/index.ts';
import { findProgram } from '../../packages/cli/src/config/tool.ts';
import { type AgentClient, type Endpoint, type Id, LIMITS } from '../../packages/core/src/index.ts';
import { type LogEntry, startServer } from '../../packages/server/src/index.ts';
import { openStore } from '../../packages/server/src/store/store.ts';
import { isTooSlow, judge, lastRound, ROUNDS, type Row } from './bench-report.ts';
import {
  type BenchRoom,
  DEAREST_CLAIM,
  FULL,
  GOAL,
  HASH,
  makeDearestRoom,
  makeRoom,
  type RoomCounts,
  SMALL,
} from './bench-room.ts';

export interface Hook {
  client: AgentClient;
  event: 'PreToolUse' | 'SessionStart';
  /** For Node. */
  args: string[];
  targetMs: number;
}

interface BenchedRoom {
  name: string;
  counts: RoomCounts;
}

/** One line of the table, with every round that was measured for it. */
interface Result {
  /** Only for a hook, which may be measured again. */
  room?: BenchedRoom;
  hook?: Hook;
  rounds: [Row, ...Row[]];
}

export interface BenchOptions {
  /** Runs that count, for each row. */
  samples?: number;
  /** Runs before them that don't. */
  warmups?: number;
  rooms?: BenchedRoom[];
  hooks?: readonly Hook[];
  /** The most characters of globs that others hold when the dearest claim comes. */
  heldGlobs?: number;
  /** Makes every answer of the server this much later, to show that the bench notices. */
  delayMs?: number;
  /** Takes what is said about single runs. The default is the error output. */
  note?: (line: string) => void;
}

const packages = join(import.meta.dirname, '..', '..', 'packages');
const MAINS: [AgentClient, main: string][] = [
  ['claude-code', join(packages, 'adapter-claude-code', 'plugin', 'hooks', 'koala-hook.mjs')],
  ['codex', join(packages, 'adapter-codex', 'bin', 'koalacode-codex-hook.mjs')],
];
/** The targets of brief §8. */
const TARGETS: [Hook['event'], targetMs: number][] = [
  ['PreToolUse', 150],
  ['SessionStart', 1000],
];
export const HOOKS: readonly Hook[] = TARGETS.flatMap(([event, targetMs]) =>
  MAINS.map(([client, main]) => ({ client, event, args: [main, event], targetMs })),
);

/** Longer than any client waits for a hook. */
const HOOK_MS = 10_000;
/** Between two runs, the clock of the server's request limit goes on by this, so no run ever waits. */
const REST_MS = 60_000;

export async function bench(options: BenchOptions = {}): Promise<Row[]> {
  const {
    rooms = [
      { name: 'small', counts: SMALL },
      { name: 'full', counts: FULL },
    ],
    hooks = HOOKS,
    heldGlobs = LIMITS.memberGlobs,
    delayMs = 0,
    note = (line) => process.stderr.write(`${line}\n`),
  } = options;
  const runs = { samples: options.samples ?? 200, warmups: options.warmups ?? 5, note };
  // Its real path, because a repository is known by that.
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'kc-bench-')));
  const results: Result[] = [];
  let places = 0;
  const newPlace = () => {
    places += 1;
    const place = join(folder, `room-${places}`);
    mkdirSync(place);
    return place;
  };
  /** Measures these hooks once each, in a new room of this size. */
  const measureHooks = async (
    { name, counts }: BenchedRoom,
    measured: readonly Hook[],
    done: (hook: Hook, row: Row) => void,
    after?: (server: Server) => Promise<void>,
  ) => {
    const place = newPlace();
    await withServer(makeRoom(place, counts), delayMs, async (server) => {
      const computer = joinedComputer(place, server);
      for (const hook of measured) {
        const title = `${name} ${hook.client} ${hook.event}`;
        const once = hookRun(hook, computer, server);
        done(hook, await measure(title, hook.targetMs, runs, server, once));
      }
      await after?.(server);
    });
  };
  const stopTiming = timeCommits();
  try {
    for (const room of rooms) {
      const add = (hook: Hook, row: Row) => results.push({ room, hook, rounds: [row] });
      await measureHooks(room, hooks, add, async (server) => {
        for (const [what, once] of await serverRuns(server)) {
          const row = await measure(`${room.name} server ${what}`, null, runs, server, once);
          results.push({ rounds: [row] });
        }
      });
    }
    const place = newPlace();
    await withServer(makeDearestRoom(place, heldGlobs), delayMs, async (server) => {
      const api = await startedSession(server);
      const once = () => claimAndRelease(server, api, [...DEAREST_CLAIM]);
      results.push({ rounds: [await measure('dearest claim', null, runs, server, once)] });
      for (const row of await measureAlone(place, joinedComputer(place, server), server, runs)) {
        results.push({ rounds: [row] });
      }
    });
    // Only now, so that one busy spell of the computer doesn't cover every round of a hook.
    for (let round = 2; round <= ROUNDS; round += 1) {
      for (const room of rooms) {
        const slow = results.filter(
          (result) => result.room === room && isTooSlow(result.rounds.at(-1) ?? result.rounds[0]),
        );
        if (slow.length === 0) continue;
        const again = slow.flatMap(({ hook }) => hook ?? []);
        await measureHooks(room, again, (hook, row) => {
          slow.find((result) => result.hook === hook)?.rounds.push(row);
        });
      }
    }
    return results.map(({ rounds }) => lastRound(rounds));
  } finally {
    stopTiming();
    rmSync(folder, { recursive: true, force: true });
  }
}

/** What the store's commits in this process took, since `timeCommits`. */
let commitMs = 0;

/**
 * Times every commit of the store, where SQLite waits for the disk. The store is not changed for it: the
 * server runs in this process, so its calls are caught on their way. Gives back what ends it.
 */
function timeCommits(): () => void {
  const { run } = StatementSync.prototype;
  StatementSync.prototype.run = function (this: StatementSync, ...values: never[]) {
    if (this.sourceSQL !== 'commit') return Reflect.apply(run, this, values);
    const start = performance.now();
    try {
      return Reflect.apply(run, this, values);
    } finally {
      commitMs += performance.now() - start;
    }
  };
  return () => {
    StatementSync.prototype.run = run;
  };
}

/**
 * The parts of a hook run that wait for the computer, each by itself: the `git` command that every hook
 * starts, and one small write to the disk, with the store's settings and without `fullfsync`.
 */
async function measureAlone(
  folder: string,
  { repo, env }: Computer,
  server: Server,
  runs: Runs,
): Promise<Row[]> {
  const git = join(env['PATH'] ?? '', 'git');
  const args = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
  const open = (fullfsync: 'on' | 'off') => {
    const db = new DatabaseSync(join(folder, `alone-${fullfsync}.db`));
    db.exec(
      `pragma journal_mode = wal; pragma synchronous = full; pragma fullfsync = ${fullfsync}`,
    );
    db.exec('create table t (a text) strict');
    return db;
  };
  const [full, plain] = [open('on'), open('off')];
  const insert = "insert into t values ('one row')";
  const works: [name: string, work: () => void][] = [
    [
      'git alone',
      () => {
        const { status } = spawnSync(git, args, { cwd: repo, env });
        if (status !== 0) throw new Error(`git ended with ${status ?? 'a signal'}`);
      },
    ],
    ['disk write alone', () => full.exec(insert)],
    ['disk write alone, no fullfsync', () => plain.exec(insert)],
  ];
  const rows: Row[] = [];
  try {
    runs.note(`git is ${realpathSync(git)}.`);
    for (const [name, work] of works) {
      let most = 0;
      const once = async () => {
        const start = performance.now();
        work();
        const ms = performance.now() - start;
        most = Math.max(most, ms);
        return ms;
      };
      rows.push(await measure(name, null, runs, server, once));
      runs.note(`${name}: the slowest of all runs took ${most.toFixed(0)} ms.`);
    }
    return rows;
  } finally {
    full.close();
    plain.close();
  }
}

interface Runs {
  samples: number;
  warmups: number;
  note: (line: string) => void;
}

/** More errors than this of one row say nothing new. */
const NOTED_ERRORS = 5;

/**
 * Says how this process, which is the server too, spent the time until the answer is called. Busy without
 * processor time is waiting, for example for the disk. Not busy means that the time went into the hook.
 */
function watchServer(): () => string {
  const start = performance.now();
  const loop = performance.eventLoopUtilization();
  const cpu = process.cpuUsage();
  const commits = commitMs;
  return () => {
    const ms = performance.now() - start;
    const busyMs = performance.eventLoopUtilization(loop).active;
    const { user, system } = process.cpuUsage(cpu);
    const cpuMs = (user + system) / 1000;
    return `${ms.toFixed(0)} ms, ${(start / 1000).toFixed(1)} s after the start. The server was busy for ${busyMs.toFixed(0)} ms of it and used ${cpuMs.toFixed(0)} ms of processor time. Its commits took ${(commitMs - commits).toFixed(0)} ms`;
  };
}

/** Runs `once`, which gives the milliseconds of a right answer and throws for any other. */
async function measure(
  name: string,
  targetMs: number | null,
  { samples: wanted, warmups, note }: Runs,
  server: Server,
  once: () => Promise<number>,
): Promise<Row> {
  const samples: number[] = [];
  let errors = 0;
  let slowest = { ms: 0, how: '' };
  for (let run = 0; run < warmups + wanted; run += 1) {
    const counts = run >= warmups;
    server.rest();
    const spent = watchServer();
    try {
      const ms = await once();
      if (!counts) continue;
      samples.push(ms);
      if (ms > slowest.ms) slowest = { ms, how: spent() };
    } catch (error) {
      if (!counts) continue;
      errors += 1;
      if (errors <= NOTED_ERRORS) {
        note(`${name}: ${(error as Error).message}\n  This run took ${spent()}.`);
      }
    }
  }
  if (targetMs !== null && slowest.how !== '')
    note(`${name}: the slowest run took ${slowest.how}.`);
  return judge({ name, samples, errors, wanted, targetMs });
}

// The server.

interface Server {
  room: BenchRoom;
  url: string;
  rest(): void;
  /** What the server logged about its last answer. */
  last(): LogEntry | undefined;
  /** Whether the room allowed this call and recorded it. */
  isAllowed(callId: Id): boolean;
}

async function withServer(
  room: BenchRoom,
  delayMs: number,
  work: (server: Server) => Promise<void>,
): Promise<void> {
  let rested = 0;
  let last: LogEntry | undefined;
  const started = await startServer({
    file: room.file,
    // The server reads the clock once for each request, so a slow clock is a slow server.
    clock: () => {
      if (delayMs > 0) sleep(delayMs);
      return new Date();
    },
    ticks: () => performance.now() + rested,
    log: (entry) => {
      last = entry;
    },
  });
  if (!started.ok) throw new Error(`the server did not start: ${started.code}`);
  try {
    // A connection of its own, past the server.
    const opened = openStore({ file: room.file, clock: () => new Date() });
    if (!opened.ok) throw new Error(`could not read the room: ${opened.code}`);
    const store = opened.value;
    try {
      await work({
        room,
        url: started.value.url,
        rest: () => {
          rested += REST_MS;
        },
        last: () => last,
        isAllowed: (callId) =>
          store.read((tx) => tx.decidedCall(room.member.id, callId))?.data.decision === 'allow',
      });
    } finally {
      store.close();
    }
  } finally {
    await started.value.close();
  }
}

/** Blocks this process, and the server with it. */
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

let ids = 0;
/** An id that no other run has. */
const nextId = (prefix: string): Id => {
  ids += 1;
  return `${prefix}_bench_${ids}`;
};

type Api = ReturnType<typeof createClient>;

const sessionBody = (sessionId: Id) =>
  ({ sessionId, client: 'claude-code', model: 'unknown', worktree: null, branch: null }) as const;

/** A client that acts for a new session. */
async function startedSession({ room, url }: Server): Promise<Api> {
  const sessionId = nextId('s');
  const options = { serverUrl: url, token: room.token, client: 'claude-code' } as const;
  const api = createClient({ ...options, sessionId, timeoutMs: 60_000 });
  need(await api.call('POST /v1/sessions', { body: sessionBody(sessionId) }));
  return api;
}

function need<T>(result: ClientResult<T>): T {
  if (!result.ok) throw new Error(`the server refused: ${result.error.code}`);
  return result.value;
}

/** The time that the server itself took for its last answer. */
function serverTime(server: Server, endpoint: Endpoint): number {
  const last = server.last();
  if (last?.endpoint !== endpoint || last.status !== 200)
    throw new Error(`no ${endpoint} in the log`);
  return last.durationMs;
}

async function serverRuns(server: Server): Promise<[what: string, once: () => Promise<number>][]> {
  const api = await startedSession(server);
  const lease = need(await api.call('POST /v1/leases', { body: { globs: ['bench/held/**'] } }));
  return [
    [
      'decide',
      async () => {
        const answer = await api.call('POST /v1/decide', {
          body: {
            callId: nextId('call'),
            callHash: HASH,
            toolName: 'Edit',
            action: 'write',
            paths: ['bench/held/a.ts'],
            outsideRepo: false,
            destructive: null,
            leases: [{ leaseId: lease.id, fence: lease.fence }],
          },
        });
        const { decision } = need(answer);
        if (decision !== 'allow') throw new Error('the room denied the call');
        return serverTime(server, 'POST /v1/decide');
      },
    ],
    ['claim', () => claimAndRelease(server, api, [`bench/${nextId('new')}/**`, 'bench/new.md'])],
    [
      'session',
      async () => {
        await startedSession(server);
        return serverTime(server, 'POST /v1/sessions');
      },
    ],
    [
      'brief',
      async () => {
        const { text } = need(await api.call('GET /v1/brief'));
        if (!text.includes(GOAL)) throw new Error('the brief has no goal');
        return serverTime(server, 'GET /v1/brief');
      },
    ],
    [
      'status',
      async () => {
        need(await api.call('GET /v1/status'));
        return serverTime(server, 'GET /v1/status');
      },
    ],
  ];
}

/** Gives the lease back, so that every claim meets the same room. */
async function claimAndRelease(server: Server, api: Api, globs: string[]): Promise<number> {
  const { id } = need(await api.call('POST /v1/leases', { body: { globs } }));
  const ms = serverTime(server, 'POST /v1/leases');
  need(await api.call('DELETE /v1/leases/{id}', { id }));
  return ms;
}

// The hooks.

interface Computer {
  repo: string;
  env: NodeJS.ProcessEnv;
}

/** A home folder and a repository that is joined to the room. */
function joinedComputer(folder: string, { room, url }: Server): Computer {
  const [bin, home, repo] = [join(folder, 'bin'), join(folder, 'home'), join(folder, 'repo')];
  for (const each of [bin, home, repo]) mkdirSync(each);
  const git = findProgram('git', process.env);
  if (git === undefined) throw new Error('the bench needs git');
  // Only git: its own folder often has a keychain tool too.
  symlinkSync(git, join(bin, 'git'));
  const env: NodeJS.ProcessEnv = {
    PATH: bin,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    // Read by the Claude Code hook only.
    CLAUDE_PROJECT_DIR: repo,
    CLAUDE_PLUGIN_DATA: join(home, 'plugin-data'),
  };
  // The tests' network guard has to hold in the hooks too.
  const guard = /--import=\S*\/no-network\.mjs/.exec(process.env['NODE_OPTIONS'] ?? '')?.[0];
  if (guard !== undefined) env['NODE_OPTIONS'] = guard;

  const made = spawnSync(git, ['init', '-q', '-b', 'main', repo], { env, encoding: 'utf8' });
  if (made.status !== 0) throw new Error(`git init failed: ${made.stderr}`);
  const { id, member, token } = room;
  const connection = {
    serverUrl: url,
    token,
    room: { id, name: 'Harbour app' },
    member: { id: member.id, name: member.name },
    expiresAt: null,
  };
  const saved = saveConnection(repo, connection, { env, platform: process.platform });
  if (!saved.ok) throw new Error(`could not join the room: ${saved.code}`);
  if (saved.value.tokenStore !== 'file') throw new Error('the token is not in a file');
  return { repo, env };
}

/** One run of a hook, and the check of its answer, which is not in the time. */
function hookRun({ client, event, args }: Hook, computer: Computer, server: Server) {
  // The calls are of one session, as in real work. Only its first one has to tell the room about it.
  const session = nextId('s');
  return async (): Promise<number> => {
    const callId = nextId('call');
    const fields =
      event === 'PreToolUse'
        ? { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: callId }
        : { source: 'startup' };
    const payload = {
      session_id: event === 'PreToolUse' ? session : nextId('s'),
      cwd: computer.repo,
      hook_event_name: event,
      ...(client === 'codex' ? { turn_id: 'turn_1' } : { prompt_id: 'prompt_1' }),
      ...fields,
    };
    const { ms, code, stdout } = await runHook(args, computer, JSON.stringify(payload));
    if (code !== 0) throw new Error(`the hook ended with ${code ?? 'a signal'}`);
    if (event === 'SessionStart') {
      if (!briefIn(stdout).includes(GOAL)) throw new Error('the hook gave no brief');
    } else if (stdout !== '') {
      throw new Error(`the hook did not allow the call: ${stdout.slice(0, 300)}`);
    } else if (!server.isAllowed(callId)) {
      // A hook that gave up is silent too.
      throw new Error('the room did not allow the call');
    }
    return ms;
  };
}

/** The text that a SessionStart hook adds to the session. Empty when there is none. */
function briefIn(stdout: string): string {
  try {
    const { hookSpecificOutput: output } = JSON.parse(stdout);
    const isBrief =
      output.hookEventName === 'SessionStart' && typeof output.additionalContext === 'string';
    return isBrief ? output.additionalContext : '';
  } catch {
    return '';
  }
}

interface Ran {
  /** From the start of the command until it ended. */
  ms: number;
  /** `null` when it was killed. */
  code: number | null;
  stdout: string;
}

function runHook(args: string[], { repo, env }: Computer, payload: string): Promise<Ran> {
  return new Promise((done, fail) => {
    const start = performance.now();
    let ms = 0;
    let stdout = '';
    const child = spawn(process.execPath, args, {
      cwd: repo,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const stuck = setTimeout(() => {
      child.kill('SIGKILL');
      // Something that it started may still have it open.
      child.stdout.destroy();
    }, HOOK_MS);
    child.on('error', (error) => {
      clearTimeout(stuck);
      fail(error);
    });
    child.on('exit', () => {
      ms = performance.now() - start;
    });
    child.on('close', (code) => {
      clearTimeout(stuck);
      done({ ms, code, stdout });
    });
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      stdout += text;
    });
    // A hook that ends without reading is judged by its answer.
    child.stdin.on('error', () => {});
    child.stdin.end(payload);
  });
}
