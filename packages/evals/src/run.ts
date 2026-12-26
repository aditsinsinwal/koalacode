/**
 * KC-203. Runs one scenario against a server and clients given as parameters.
 *
 * Purity: no I/O, clock or randomness of its own. Everything outside is reached through the drivers.
 * Reads: its arguments and what the drivers return.
 */
import type { RoomEvent } from '@koalacode/core';
import { diffEvents, type HookOutput, readClaudeCodeHook } from './compare.ts';
import type {
  ApiStep,
  ControlStep,
  Decision,
  Scenario,
  ScenarioClient,
  ScenarioRoom,
  Step,
} from './scenario.ts';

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

export interface Drivers {
  server: ServerDriver;
  client: ClientDriver;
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

function checkAnswer(
  expected: { decision: Decision; code?: string; absent?: string[] },
  got: { decision: Decision; code?: string | null },
  output: string,
): void {
  const words = (d: Decision, code?: string | null) => (code ? `${d} ${code}` : d);
  if (got.decision !== expected.decision || (got.code ?? null) !== (expected.code ?? null)) {
    fail(
      `expected ${words(expected.decision, expected.code)}, got ${words(got.decision, got.code)}`,
    );
  }
  for (const canary of expected.absent ?? []) {
    if (output.includes(canary)) fail(`canary ${canary} reached the caller`);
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

async function act(step: Step, scenario: Scenario, drivers: Drivers): Promise<void> {
  const client = (name: string) => scenario.clients.find((c) => c.name === name) as ScenarioClient;
  if (step.kind === 'hook') {
    const who = client(step.client);
    if (who.client !== 'claude-code') {
      throw new Stop('not_run', `no documented way to read a ${who.client} hook result yet`);
    }
    const output = ran(await drivers.client.hook(who, step.payload));
    const reading = readClaudeCodeHook(output);
    if (!reading.ok) fail(`${reading.code}: exit code ${output.exitCode}, unusable output`);
    checkAnswer(step.expect, { decision: reading.value }, `${output.stdout}\n${output.stderr}`);
  } else if (step.kind === 'api') {
    const caller: Caller =
      step.client === undefined ? { member: step.member } : { client: client(step.client) };
    const { method, path, body } = step;
    const request = body === undefined ? { method, path } : { method, path, body };
    const answer = ran(await drivers.server.request(caller, request));
    checkAnswer(step.expect, decided(path, answer), JSON.stringify(answer.body) ?? '');
  } else {
    await control(step, drivers.server);
  }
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
  let last: string | null = null;
  const newEvents = async () => {
    const { events } = ran(await drivers.server.events(last));
    last = events.at(-1)?.event_id ?? last;
    return events;
  };
  await newEvents(); // What setting the room up recorded is not part of any step.

  let serverUp = true;
  for (const step of scenario.steps) {
    await act(step, scenario, drivers);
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
