/**
 * KC-203. Strict validation of an untrusted scenario. No coercion, unknown fields are refused.
 *
 * Purity: pure. Never throws.
 * Reads: only its argument.
 */
import {
  ACTION_CLASSES,
  AGENT_CLIENTS,
  ERROR_CODES,
  type EventKind,
  FAIL_MODES,
  ROLES,
} from '@koalacode/core';
import type { Scenario } from './scenario.ts';

export type ScenarioErrorCode =
  | 'invalidJson'
  | 'wrongType'
  | 'missingField'
  | 'unknownField'
  | 'badValue'
  | 'unknownReference'
  | 'duplicate';

export type ScenarioResult =
  { ok: true; value: Scenario } | { ok: false; code: ScenarioErrorCode; at: string };

/** Listed here because core has the kinds only as a type. The type check keeps the list complete. */
const EVENT_KINDS: Record<EventKind, true> = {
  'room.created': true,
  'settings.changed': true,
  'member.invited': true,
  'member.joined': true,
  'member.changed': true,
  'member.role-changed': true,
  'member.revoked': true,
  'member.forgotten': true,
  'session.started': true,
  'session.ended': true,
  'subagent.started': true,
  'subagent.ended': true,
  'prompt.submitted': true,
  'turn.ended': true,
  'tool.decided': true,
  'tool.completed': true,
  'tool.failed': true,
  'lease.granted': true,
  'lease.renewed': true,
  'lease.released': true,
  'lease.pending': true,
  'lease.taken-over': true,
  'lease.expired': true,
  'lease.broken': true,
  'approval.requested': true,
  'approval.decided': true,
  'approval.expired': true,
  'approval.used': true,
  'goal.set': true,
  'decision.recorded': true,
  'task.created': true,
  'task.changed': true,
  'handoff.posted': true,
  'handoff.accepted': true,
  'nudge.sent': true,
  'nudge.read': true,
  'retention.pruned': true,
};

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MEMBER_NAME = /^[a-z0-9-]{1,32}$/;
const API_PATH = /^\/v1(\/[A-Za-z0-9_-]+)+(\?[A-Za-z0-9_=&-]*)?$/;

/** Used only inside this module, and caught before it leaves. */
class Refusal {
  code: ScenarioErrorCode;
  at: string;
  constructor(code: ScenarioErrorCode, at: string) {
    this.code = code;
    this.at = at;
  }
}

function check(condition: boolean, code: ScenarioErrorCode, at: string): asserts condition {
  if (!condition) throw new Refusal(code, at);
}

type Fields = Record<string, unknown>;

function record(value: unknown, at: string): Fields {
  check(typeof value === 'object' && value !== null && !Array.isArray(value), 'wrongType', at);
  return value as Fields;
}

function object(value: unknown, at: string, required: string[], optional: string[] = []): Fields {
  const fields = record(value, at);
  for (const key of Object.keys(fields)) {
    check(required.includes(key) || optional.includes(key), 'unknownField', `${at}.${key}`);
  }
  for (const key of required) check(Object.hasOwn(fields, key), 'missingField', `${at}.${key}`);
  return fields;
}

function list(value: unknown, at: string, item: (v: unknown, at: string) => void, min = 0): void {
  check(Array.isArray(value), 'wrongType', at);
  check(value.length >= min, 'badValue', at);
  value.forEach((v, i) => {
    item(v, `${at}[${i}]`);
  });
}

function string(value: unknown, at: string, pattern?: RegExp): string {
  check(typeof value === 'string', 'wrongType', at);
  check(pattern ? pattern.test(value) : value !== '', 'badValue', at);
  return value;
}

function oneOf(value: unknown, at: string, allowed: readonly string[]): string {
  const text = string(value, at);
  check(allowed.includes(text), 'badValue', at);
  return text;
}

function positiveInteger(value: unknown, at: string): void {
  check(typeof value === 'number', 'wrongType', at);
  check(Number.isSafeInteger(value) && value > 0, 'badValue', at);
}

function unique(seen: Set<string>, value: string, at: string): void {
  check(!seen.has(value), 'duplicate', at);
  seen.add(value);
}

function retention(value: unknown, at: string): void {
  if (record(value, at)['keep'] === 'until-deleted') {
    object(value, at, ['keep']);
    return;
  }
  const fields = object(value, at, ['keep', 'days']);
  oneOf(fields['keep'], `${at}.keep`, ['days']);
  positiveInteger(fields['days'], `${at}.days`);
}

function settings(value: unknown, at: string): void {
  const s = object(value, at, [
    'roomName',
    'failMode',
    'retention',
    'protectedPaths',
    'approvalPolicy',
    'briefTokenBudget',
  ]);
  string(s['roomName'], `${at}.roomName`);
  oneOf(s['failMode'], `${at}.failMode`, FAIL_MODES);
  const kept = object(s['retention'], `${at}.retention`, ['events', 'content']);
  retention(kept['events'], `${at}.retention.events`);
  retention(kept['content'], `${at}.retention.content`);
  list(s['protectedPaths'], `${at}.protectedPaths`, (v, p) => string(v, p));
  const policy = object(s['approvalPolicy'], `${at}.approvalPolicy`, [...ACTION_CLASSES]);
  for (const action of ACTION_CLASSES) {
    const where = `${at}.approvalPolicy.${action}`;
    const rule = object(policy[action], where, ['requiredFor', 'approvers']);
    for (const key of ['requiredFor', 'approvers']) {
      list(rule[key], `${where}.${key}`, (v, p) => oneOf(v, p, ROLES));
    }
  }
  positiveInteger(s['briefTokenBudget'], `${at}.briefTokenBudget`);
}

interface Declared {
  members: Set<string>;
  /** Client name to the fields a step needs. */
  clients: Map<string, { client: string; sessionId: string }>;
}

function principal(value: unknown, at: string, declared: Declared, person: boolean): void {
  const text = string(value, at);
  const [type, first = '', second, ...rest] = text.split(':');
  if (type === 'human' && second === undefined) {
    check(declared.members.has(first), 'unknownReference', at);
    return;
  }
  check(!person, 'badValue', at);
  if (text === 'system') return;
  check(type === 'agent' || type === 'subagent', 'badValue', at);
  check(second !== undefined && rest.length === 0 && ID.test(second), 'badValue', at);
  check((AGENT_CLIENTS as readonly string[]).includes(first), 'badValue', at);
  if (type === 'subagent') return;
  const known = [...declared.clients.values()];
  check(
    known.some((c) => c.client === first && c.sessionId === second),
    'unknownReference',
    at,
  );
}

function expectedEvent(value: unknown, at: string, declared: Declared): void {
  const e = object(value, at, ['kind', 'actor_id', 'on_behalf_of'], ['data']);
  oneOf(e['kind'], `${at}.kind`, Object.keys(EVENT_KINDS));
  principal(e['actor_id'], `${at}.actor_id`, declared, false);
  principal(e['on_behalf_of'], `${at}.on_behalf_of`, declared, true);
  if (!Object.hasOwn(e, 'data')) return;
  for (const [key, v] of Object.entries(record(e['data'], `${at}.data`))) {
    const plain = v === null || ['string', 'number', 'boolean'].includes(typeof v);
    check(plain, 'wrongType', `${at}.data.${key}`);
  }
}

function expectation(
  value: unknown,
  at: string,
  declared: Declared,
  kind: string,
): { events: unknown[]; decision?: string } {
  const required = kind === 'control' ? ['events'] : ['decision', 'events'];
  const optional = kind === 'control' ? [] : kind === 'api' ? ['absent', 'code'] : ['absent'];
  const e = object(value, at, required, optional);
  list(e['events'], `${at}.events`, (v, p) => expectedEvent(v, p, declared));
  const events = e['events'] as unknown[];
  if (kind === 'control') return { events };
  const decision = oneOf(e['decision'], `${at}.decision`, ['allow', 'deny']);
  if (Object.hasOwn(e, 'absent')) {
    list(e['absent'], `${at}.absent`, (v, p) => string(v, p, ID), 1);
  }
  if (kind === 'api') {
    if (decision === 'allow') check(!Object.hasOwn(e, 'code'), 'badValue', `${at}.code`);
    else {
      check(Object.hasOwn(e, 'code'), 'missingField', `${at}.code`);
      oneOf(e['code'], `${at}.code`, ERROR_CODES);
    }
  }
  return { events, decision };
}

const STEP_FIELDS = {
  hook: { required: ['client', 'payload'], optional: [] },
  api: { required: ['method', 'path'], optional: ['client', 'member', 'body'] },
  control: { required: ['control'], optional: ['seconds'] },
} satisfies Record<string, { required: string[]; optional: string[] }>;

function steps(value: unknown, declared: Declared): void {
  const ids = new Set<string>();
  let serverUp = true;
  list(
    value,
    '$.steps',
    (item, at) => {
      const given = record(item, at);
      check(Object.hasOwn(given, 'kind'), 'missingField', `${at}.kind`);
      const kind = oneOf(given['kind'], `${at}.kind`, Object.keys(STEP_FIELDS));
      const fields = STEP_FIELDS[kind as keyof typeof STEP_FIELDS];
      const step = object(item, at, ['id', 'kind', 'expect', ...fields.required], fields.optional);
      unique(ids, string(step['id'], `${at}.id`, ID), `${at}.id`);
      const { events } = expectation(step['expect'], `${at}.expect`, declared, kind);

      if (kind === 'control') {
        const control = oneOf(step['control'], `${at}.control`, [
          'advance-time',
          'stop-server',
          'start-server',
        ]);
        if (control === 'advance-time') {
          check(Object.hasOwn(step, 'seconds'), 'missingField', `${at}.seconds`);
          positiveInteger(step['seconds'], `${at}.seconds`);
        } else {
          check(!Object.hasOwn(step, 'seconds'), 'unknownField', `${at}.seconds`);
          check(serverUp === (control === 'stop-server'), 'badValue', `${at}.control`);
          serverUp = control === 'start-server';
        }
      } else if (kind === 'hook') {
        const client = declared.clients.get(string(step['client'], `${at}.client`));
        check(client !== undefined, 'unknownReference', `${at}.client`);
        const payload = record(step['payload'], `${at}.payload`);
        // Codex field names are not documented here yet, so only Claude Code's are checked.
        if (client.client === 'claude-code') {
          string(payload['hook_event_name'], `${at}.payload.hook_event_name`);
          check(payload['session_id'] === client.sessionId, 'badValue', `${at}.payload.session_id`);
        }
      } else {
        oneOf(step['method'], `${at}.method`, ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
        string(step['path'], `${at}.path`, API_PATH);
        if (Object.hasOwn(step, 'body')) record(step['body'], `${at}.body`);
        const byClient = Object.hasOwn(step, 'client');
        check(byClient !== Object.hasOwn(step, 'member'), 'badValue', at);
        if (byClient) {
          const name = string(step['client'], `${at}.client`);
          check(declared.clients.has(name), 'unknownReference', `${at}.client`);
        } else {
          const name = string(step['member'], `${at}.member`);
          check(declared.members.has(name), 'unknownReference', `${at}.member`);
        }
      }
      // Nothing can be read from a stopped server. What syncs later is listed on a later step.
      check(serverUp || events.length === 0, 'badValue', `${at}.expect.events`);
    },
    1,
  );
  check(serverUp, 'badValue', '$.steps');
}

function scenario(value: unknown): void {
  const s = object(value, '$', ['format', 'id', 'title', 'room', 'clients', 'steps']);
  oneOf(s['format'], '$.format', ['koalacode-scenario-1']);
  string(s['id'], '$.id', ID);
  string(s['title'], '$.title');

  const declared: Declared = { members: new Set(), clients: new Map() };
  const room = object(s['room'], '$.room', ['settings', 'members']);
  settings(room['settings'], '$.room.settings');
  let owners = 0;
  list(room['members'], '$.room.members', (v, at) => {
    const m = object(v, at, ['name', 'role']);
    unique(declared.members, string(m['name'], `${at}.name`, MEMBER_NAME), `${at}.name`);
    if (oneOf(m['role'], `${at}.role`, ROLES) === 'owner') owners++;
  });
  check(owners > 0, 'badValue', '$.room.members');

  const sessions = new Set<string>();
  list(s['clients'], '$.clients', (v, at) => {
    const c = object(v, at, ['name', 'member', 'client', 'sessionId']);
    const name = string(c['name'], `${at}.name`, ID);
    check(!declared.clients.has(name), 'duplicate', `${at}.name`);
    const member = string(c['member'], `${at}.member`);
    check(declared.members.has(member), 'unknownReference', `${at}.member`);
    const client = oneOf(c['client'], `${at}.client`, AGENT_CLIENTS);
    const sessionId = string(c['sessionId'], `${at}.sessionId`, ID);
    unique(sessions, sessionId, `${at}.sessionId`);
    declared.clients.set(name, { client, sessionId });
  });

  steps(s['steps'], declared);
}

/** Takes an already parsed value, and returns that same value when it is a scenario. */
export function validateScenario(value: unknown): ScenarioResult {
  try {
    scenario(value);
    return { ok: true, value: value as Scenario };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, code: error.code, at: error.at };
    // Only a value that JSON cannot produce, such as a throwing getter, gets here.
    return { ok: false, code: 'wrongType', at: '$' };
  }
}

export function parseScenario(text: string): ScenarioResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, code: 'invalidJson', at: '$' };
  }
  return validateScenario(value);
}
