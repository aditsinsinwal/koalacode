/**
 * KC-203. KC-250. Runs one scenario against a server and clients given as parameters.
 *
 * Purity: no I/O, clock or randomness of its own. Everything outside is reached through the drivers.
 * Reads: its arguments and what the drivers return.
 */
import type { RoomEvent } from '@koalacode/core';
import {
  diffEvents,
  type HookOutput,
  readClaudeCodeHook,
  readCodexHook,
  readMcpResult,
} from './compare.ts';
import type {
  ApiStep,
  ControlStep,
  Decision,
  Json,
  Scenario,
  ScenarioClient,
  ScenarioRoom,
  Step,
} from './scenario.ts';
import { at, fill, same } from './values.ts';

export type Status = 'passed' | 'failed' | 'not_run' | 'not_applicable';

/** A driver that cannot do something says so. It never pretends. */
export interface Unavailable {
  ran: false;
  status: 'not_run' | 'not_applicable';
  reason: string;
}
export type Answer<T> = ({ ran: true } & T) | Unavailable;

export type Caller = { client: ScenarioClient } | { member: string };

/** A real koalacode server on loopback, set up for one scenario. */
export interface ServerDriver {
  setup(
    room: ScenarioRoom,
    clients: readonly ScenarioClient[],
  ): Promise<Answer<{ memberIds: Record<string, string> }>>;
  /**
   * `code` is `null` on HTTP 200, otherwise the error code. `POST /v1/decide` denies with HTTP 200,
   * so the runner reads that decision from the body itself.
   */
  request(
    as: Caller,
    request: Pick<ApiStep, 'method' | 'path' | 'body'>,
  ): Promise<Answer<{ code: string | null; body: unknown }>>;
  /** Every event after this id, unfiltered (the owner's view, all pages). */
  events(after: string | null): Promise<Answer<{ events: RoomEvent[] }>>;
  advanceTime?(seconds: number): Promise<Answer<object>>;
  stop?(): Promise<Answer<object>>;
  start?(): Promise<Answer<object>>;
  close(): Promise<void>;
}

/** Runs the real adapter's hook entry point as a child process, with the payload on stdin. */
export interface ClientDriver {
  hook(client: ScenarioClient, payload: Record<string, unknown>): Promise<Answer<HookOutput>>;
}

/** KC-250. Runs `koala` as a person, in that member's own folder, with `--json`. */
export interface CliDriver {
  run(member: string, args: readonly string[]): Promise<Answer<HookOutput>>;
}

/** KC-250. Starts the MCP server for this client's session and makes one `tools/call`. */
export interface McpDriver {
  call(
    client: ScenarioClient,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<Answer<{ result: unknown }>>;
}

export interface Drivers {
  server: ServerDriver;
  client: ClientDriver;
  /** Without it, `cli` steps are `not_run`. */
  cli?: CliDriver;
  /** Without it, `mcp` steps are `not_run`. */
  mcp?: McpDriver;
}

export interface Outcome {
  status: Status;
  reason: string;
}

export interface Report extends Outcome {
  id: string;
  steps: (Outcome & { id: string })[];
}

/** Thrown inside this module to end a step, and caught before it leaves. */
class Stop {
  outcome: Outcome;
  constructor(status: Status, reason: string) {
    this.outcome = { status, reason };
  }
}

function ran<T>(answer: Answer<T>): T {
  if (!answer.ran) throw new Stop(answer.status, answer.reason);
  return answer;
}

function fail(reason: string): never {
  throw new Stop('failed', reason);
}

function outcomeOf(error: unknown): Outcome {
  if (error instanceof Stop) return error.outcome;
  return { status: 'failed', reason: error instanceof Error ? error.message : String(error) };
}

interface Expected {
  decision: Decision;
  code?: string;
  absent?: string[];
  present?: string[];
  body?: Record<string, Json>;
}

/** What a step got back: its decision, everything the caller saw, and the answer as JSON if any. */
interface Got {
  decision: Decision;
  code?: string | null;
  output: string;
  json?: unknown;
}

function checkAnswer(expected: Expected, got: Got): void {
  const words = (d: Decision, code?: string | null) => (code ? `${d} ${code}` : d);
  if (got.decision !== expected.decision || (got.code ?? null) !== (expected.code ?? null)) {
    fail(
      `expected ${words(expected.decision, expected.code)}, got ${words(got.decision, got.code)}`,
    );
  }
  for (const canary of expected.absent ?? []) {
    if (got.output.includes(canary)) fail(`canary ${canary} reached the caller`);
  }
  for (const text of expected.present ?? []) {
    if (!got.output.includes(text)) fail(`the answer does not hold ${JSON.stringify(text)}`);
  }
  for (const [pointer, want] of Object.entries(expected.body ?? {})) {
    if (got.json === undefined) fail('the answer is not JSON, so its fields cannot be checked');
    const found = at(got.json, pointer);
    if (!same(found, want)) {
      fail(`answer ${pointer}: expected ${JSON.stringify(want)}, got ${JSON.stringify(found)}`);
    }
  }
}

/** Keeps values from an answer under their names. */
function keep(step: Step, got: Got, saved: Record<string, string>): void {
  if (step.kind === 'hook' || step.kind === 'control') return;
  for (const [name, where] of Object.entries(step.save ?? {})) {
    let value: unknown;
    if (step.kind === 'mcp') value = new RegExp(where).exec(got.output)?.[1];
    else value = got.json === undefined ? undefined : at(got.json, where);
    if (typeof value !== 'string' && typeof value !== 'number') {
      fail(`nothing to keep as ${name} at ${where}`);
    }
    saved[name] = String(value);
  }
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What an API answer decided. `POST /v1/decide` says it in the body (api-v1). */
function decided(
  path: string,
  answer: { code: string | null; body: unknown },
): { decision: Decision; code: string | null } {
  if (answer.code !== null) return { decision: 'deny', code: answer.code };
  if (path !== '/v1/decide') return { decision: 'allow', code: null };
  const body = isRecord(answer.body) ? answer.body : {};
  if (body['decision'] === 'allow') return { decision: 'allow', code: null };
  const error = body['error'];
  if (body['decision'] === 'deny' && isRecord(error) && typeof error['code'] === 'string') {
    return { decision: 'deny', code: error['code'] };
  }
  return fail('POST /v1/decide answered without a readable decision');
}

async function act(step: Step, scenario: Scenario, drivers: Drivers): Promise<Got | undefined> {
  const client = (name: string) => scenario.clients.find((c) => c.name === name) as ScenarioClient;
  if (step.kind === 'hook') {
    const who = client(step.client);
    const output = ran(await drivers.client.hook(who, step.payload));
    const reading = (who.client === 'codex' ? readCodexHook : readClaudeCodeHook)(output);
    if (!reading.ok) fail(`${reading.code}: exit code ${output.exitCode}, unusable output`);
    return { decision: reading.value, output: `${output.stdout}\n${output.stderr}` };
  }
  if (step.kind === 'api') {
    const caller: Caller =
      step.client === undefined ? { member: step.member } : { client: client(step.client) };
    const { method, path, body } = step;
    const request = body === undefined ? { method, path } : { method, path, body };
    const answer = ran(await drivers.server.request(caller, request));
    return {
      ...decided(path, answer),
      output: JSON.stringify(answer.body) ?? '',
      json: answer.body,
    };
  }
  if (step.kind === 'cli') {
    if (!drivers.cli) throw new Stop('not_run', 'there is no driver for the koala command');
    const output = ran(await drivers.cli.run(step.member, step.args));
    const json = parsed(output.stdout);
    if (output.exitCode === 0) return { decision: 'allow', output: output.stdout, json };
    const code =
      typeof json === 'object' && json !== null ? (json as { code?: unknown }).code : null;
    if (typeof code !== 'string') fail(`koala exited ${output.exitCode} without a JSON error`);
    return { decision: 'deny', code, output: `${output.stdout}\n${output.stderr}`, json };
  }
  if (step.kind === 'mcp') {
    if (!drivers.mcp) throw new Stop('not_run', 'there is no driver for the MCP server');
    const answer = ran(await drivers.mcp.call(client(step.client), step.tool, step.args));
    const reading = readMcpResult(answer.result);
    if (!reading.ok) fail(`the MCP server gave no readable result for ${step.tool}`);
    const { decision, code, text } = reading.value;
    return { decision, code, output: text };
  }
  await control(step, drivers.server);
  return undefined;
}

async function control(step: ControlStep, server: ServerDriver): Promise<void> {
  const missing = () => new Stop('not_run', `the server driver cannot ${step.control}`);
  if (step.control === 'advance-time') {
    if (!server.advanceTime) throw missing();
    ran(await server.advanceTime(step.seconds));
    return;
  }
  const change = step.control === 'stop-server' ? server.stop : server.start;
  if (!change) throw missing();
  ran(await change.call(server));
}

async function runSteps(
  scenario: Scenario,
  drivers: Drivers,
  done: Report['steps'],
): Promise<void> {
  const { memberIds } = ran(await drivers.server.setup(scenario.room, scenario.clients));
  const saved: Record<string, string> = {};
  for (const [name, id] of Object.entries(memberIds)) saved[`member:${name}`] = id;
  let last: string | null = null;
  const newEvents = async () => {
    const { events } = ran(await drivers.server.events(last));
    last = events.at(-1)?.event_id ?? last;
    return events;
  };
  await newEvents(); // What setting the room up recorded is not part of any step.

  let serverUp = true;
  for (const given of scenario.steps) {
    const filled = fill(given, saved);
    if (!filled.ok) fail(`no value for {{${filled.missing}}}`);
    const step = filled.value;
    const got = await act(step, scenario, drivers);
    if (got !== undefined && step.kind !== 'control') {
      checkAnswer(step.expect, got);
      keep(step, got, saved);
    }
    if (step.kind === 'control' && step.control !== 'advance-time') {
      serverUp = step.control === 'start-server';
    }
    if (serverUp) {
      const difference = diffEvents(step.expect.events, await newEvents(), memberIds);
      if (difference !== null) fail(difference);
    }
    done.push({ id: step.id, status: 'passed', reason: 'as expected' });
  }
}

/**
 * Stops at the first step that does not pass, because later steps would start from the wrong state.
 * `passed` means every step ran and matched. Expects a validated scenario. Never rejects.
 */
export async function runScenario(scenario: Scenario, drivers: Drivers): Promise<Report> {
  const steps: Report['steps'] = [];
  let outcome: Outcome = { status: 'passed', reason: `all ${scenario.steps.length} steps ran` };
  try {
    await runSteps(scenario, drivers, steps);
  } catch (error) {
    const stopped = outcomeOf(error);
    const at = scenario.steps[steps.length]?.id ?? '';
    steps.push({ id: at, ...stopped });
    outcome = { status: stopped.status, reason: `step ${at}: ${stopped.reason}` };
    for (const step of scenario.steps.slice(steps.length)) {
      steps.push({ id: step.id, status: 'not_run', reason: `step ${at} did not pass` });
    }
  }
  try {
    await drivers.server.close();
  } catch (error) {
    const { reason } = outcomeOf(error);
    outcome = { status: 'failed', reason: `${outcome.reason}; closing the server: ${reason}` };
  }
  return { id: scenario.id, ...outcome, steps };
}
