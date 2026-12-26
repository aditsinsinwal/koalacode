/**
 * KC-203. The shape of a scenario (D-201). A scenario is data.
 *
 * Purity: types only.
 * Reads: nothing.
 */
import type { AgentClient, ErrorCode, EventKind, Role, RoomSettings } from '@koalacode/core';

export interface ScenarioMember {
  name: string;
  role: Role;
}

/** One agent session, run by one member. */
export interface ScenarioClient {
  name: string;
  member: string;
  client: AgentClient;
  sessionId: string;
}

export interface ScenarioRoom {
  settings: RoomSettings;
  members: ScenarioMember[];
}

/**
 * A person is written `human:<member name>`, because the server picks member ids. Agents are written
 * as the API writes them, since the scenario picks the session id.
 */
export interface ExpectedEvent {
  kind: EventKind;
  actor_id: string;
  on_behalf_of: string;
  /** Each field listed must be equal. Fields not listed are not checked. */
  data?: Record<string, string | number | boolean | null>;
}

export type Decision = 'allow' | 'deny';

interface ExpectedEffects {
  /** Every event the step records, in order. No more and no fewer. */
  events: ExpectedEvent[];
}

interface ExpectedAnswer extends ExpectedEffects {
  decision: Decision;
  /** Canaries that must not appear in what the caller gets back. */
  absent?: string[];
}

export interface HookStep {
  id: string;
  kind: 'hook';
  client: string;
  /** What the coding agent puts on the hook's stdin. */
  payload: Record<string, unknown>;
  expect: ExpectedAnswer;
}

/** A request to the API, made as an agent session (`client`) or as a person (`member`). */
export type ApiStep = {
  id: string;
  kind: 'api';
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: Record<string, unknown>;
  /** `code` is there exactly when the decision is `deny`. */
  expect: ExpectedAnswer & { code?: ErrorCode };
} & ({ client: string; member?: never } | { member: string; client?: never });

export type ControlStep = { id: string; kind: 'control'; expect: ExpectedEffects } & (
  | { control: 'advance-time'; seconds: number }
  | { control: 'stop-server' | 'start-server'; seconds?: never }
);

export type Step = HookStep | ApiStep | ControlStep;

export interface Scenario {
  format: 'koalacode-scenario-1';
  id: string;
  title: string;
  room: ScenarioRoom;
  clients: ScenarioClient[];
  steps: Step[];
}
