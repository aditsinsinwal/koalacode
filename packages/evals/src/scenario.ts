/**
 * KC-203. KC-250. The shape of a scenario (D-201). A scenario is data.
 *
 * Purity: types only.
 * Reads: nothing.
 */
import type { AgentClient, ErrorCode, EventKind, Role, RoomSettings } from '@koalacode/core';

export interface ScenarioMember {
  name: string;
  role: Role;
  /** `false` for a member who is invited but never joins, so is not an active member (KC-250). */
  joins?: false;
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

/** A JSON value, as a scenario can write it. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

interface ExpectedAnswer extends ExpectedEffects {
  decision: Decision;
  /** Canaries that must not appear in what the caller gets back. */
  absent?: string[];
  /**
   * KC-250. Values the answer must hold. Each key is a JSON pointer (RFC 6901) into the JSON answer
   * of an `api` or `cli` step, and each value must be deeply equal. Not for `hook` or `mcp` steps,
   * whose answers are text.
   */
  body?: Record<string, Json>;
  /** KC-250. Text that must appear in what the caller gets back. */
  present?: string[];
}

/**
 * KC-250. Values kept from an answer for later steps, which write them as `{{name}}` in any string.
 * For `api` and `cli` steps the value is a JSON pointer into the answer. For `mcp` steps it is a
 * regular expression with one group, matched against the tool's text. `{{member:<name>}}` is always
 * there, and is the id the server gave that member.
 */
export type Saves = Record<string, string>;

export interface HookStep {
  id: string;
  kind: 'hook';
  client: string;
  /**
   * KC-250. A captured fixture under `fixtures/<client>/`, such as `PreToolUse/edit.json`. The loader
   * puts its fields under `payload`'s, and sets `session_id` to the client's.
   */
  fixture?: string;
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
  save?: Saves;
} & ({ client: string; member?: never } | { member: string; client?: never });

/**
 * KC-250. `koala <args> --json`, typed by a person in their own terminal. Exit 0 is `allow`. Any
 * other exit is `deny`, and `code` is the one the command printed.
 */
export interface CliStep {
  id: string;
  kind: 'cli';
  member: string;
  args: string[];
  expect: ExpectedAnswer & { code?: string };
  save?: Saves;
}

/**
 * KC-250. One `tools/call` to the koalacode MCP server, started for this client's session as the
 * agent would start it. The session id goes in as the PreToolUse hook would put it. A result with
 * `isError` is `deny`, with the code the tool's text names.
 */
export interface McpStep {
  id: string;
  kind: 'mcp';
  client: string;
  tool: string;
  args: Record<string, unknown>;
  expect: ExpectedAnswer & { code?: string };
  save?: Saves;
}

export type ControlStep = { id: string; kind: 'control'; expect: ExpectedEffects } & (
  | { control: 'advance-time'; seconds: number }
  | { control: 'stop-server' | 'start-server'; seconds?: never }
);

export type Step = HookStep | ApiStep | CliStep | McpStep | ControlStep;

export interface Scenario {
  format: 'koalacode-scenario-1';
  id: string;
  title: string;
  room: ScenarioRoom;
  clients: ScenarioClient[];
  steps: Step[];
}
