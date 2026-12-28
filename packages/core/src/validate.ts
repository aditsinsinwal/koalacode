/**
 * KC-101. Checks requests, queries, path ids and headers: once, strictly, without converting.
 *
 * Purity: pure.
 * Reads: only its arguments. The `Authorization` header is never read.
 *
 * One table lists the fields of every endpoint, and the compiler checks it against `api.ts`. A result
 * is always a new value, and a refusal names the field but never repeats what was in it.
 */
import {
  API_VERSION,
  type Endpoint,
  HEADERS,
  LIMITS,
  type QueryOf,
  type ReportedEvent,
  type RequestOf,
} from './api.ts';
import {
  ACTION_CLASSES,
  APPROVAL_STATES,
  type ApprovalPolicy,
  type ApprovalRule,
  DESTRUCTIVE_OPERATIONS,
} from './approvals.ts';
import type { Failure } from './errors.ts';
import {
  CHANNELS,
  type EventData,
  type ReportableKind,
  TOOL_ACTIONS,
  type ToolOutcome,
} from './events.ts';
import type { Id, Unknown } from './ids.ts';
import type { LeaseProof } from './leases.ts';
import { HANDOFF_STATES, type HandoffRecipient, TASK_STATES } from './memory.ts';
import { AGENT_CLIENTS, type EventClient, ROLES } from './principals.ts';
import { redact } from './redact.ts';
import { type Checked, entryIn, fieldIn, guarded, type Path, refuse } from './refusal.ts';
import type { Result } from './result.ts';
import {
  FAIL_MODES,
  type Retention,
  type RetentionSettings,
  type RoomSettings,
  type UsageCaps,
} from './settings.ts';
import { parseTime } from './time.ts';

type Check<T> = (value: unknown, path: Path) => Checked<T>;

/** A check for every field. One that may be left out is written as `{ optional: check }`. */
type Fields<T> = {
  [K in keyof T]-?: object extends Pick<T, K>
    ? { optional: Check<Exclude<T[K], undefined>> }
    : Check<T[K]>;
};
type AnyFields = Readonly<Record<string, Check<unknown> | { optional: Check<unknown> }>>;

const accept = <T>(value: T): Checked<T> => ({ ok: true, value });

// Text

function isLonger(text: string, limit: number): boolean {
  // A character is one or two UTF-16 units, so most texts need no counting.
  if (text.length <= limit) return false;
  return text.length > 2 * limit || Array.from(text).length > limit;
}

/** Text of at most `limit` characters, and `maxParts` parts between `/`, for which `fits` is true. */
function text(limit: number, fits: (text: string) => boolean, maxParts?: number): Check<string> {
  return (value, path) => {
    if (typeof value !== 'string') return refuse(path, 'wrong-type');
    if (isLonger(value, limit)) return refuse(path, 'too-long');
    if (maxParts !== undefined && value.split('/').length > maxParts) {
      return refuse(path, 'too-long');
    }
    return fits(value) ? accept(value) : refuse(path, 'bad-format');
  };
}

const isBlank = (value: string) => value.trim() === '';
const isOneLine = (value: string) => !/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u.test(value);
const isLongText = (value: string) => !/\p{Cs}|(?!\n|\t|\r\n)\p{Cc}/u.test(value);

const isPath = (value: string) =>
  !/[\p{Cc}\p{Cs}\\]|^[a-z]:/iu.test(value) &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const isGlob = (value: string) =>
  isPath(value) && value.split('/').every((part) => part === '**' || !part.includes('**'));
const isFolderName = (value: string) =>
  isOneLine(value) && !isBlank(value) && isPath(value) && !value.includes('/');

const line = (limit: number) => text(limit, (value) => isOneLine(value) && !isBlank(value));
const longText = (limit: number) => text(limit, isLongText);
const filledText = (limit: number) => text(limit, (value) => isLongText(value) && !isBlank(value));
/** Members see ids, and a redacted one would no longer name the same thing (D-114, 12). */
const id = text(64, (value) => /^[\w-]+$/.test(value) && redact(value) === value);
const code = text(LIMITS.opaque, (value) => /^[\w.~-]+$/.test(value));
const memberName = text(LIMITS.memberName, (value) => /^[a-z0-9-]+$/.test(value));
const commit = text(LIMITS.commit.max, (value) => /^[0-9a-f]{7,}$/.test(value));
const saltedHash = text(Number.POSITIVE_INFINITY, (value) =>
  /^hmac-sha256:[0-9a-f]{64}$/.test(value),
);
const time = text(Number.POSITIVE_INFINITY, (value) => parseTime(value) !== null);
const path = text(LIMITS.path, isPath, LIMITS.pathParts);
/** Every member sees globs, and redacted ones would match other paths, so one with a secret is refused (D-113, 10). */
const glob = text(
  LIMITS.path,
  (value) => isGlob(value) && redact(value) === value,
  LIMITS.pathParts,
);
const model = line(LIMITS.model);
const branch = line(LIMITS.branch);
const worktree = text(LIMITS.worktree, isFolderName);

// Other single values

function oneOf<T extends string>(...allowed: readonly T[]): Check<T> {
  return (value, path) => {
    if (typeof value !== 'string') return refuse(path, 'wrong-type');
    const found = allowed.find((item) => item === value);
    return found === undefined ? refuse(path, 'not-allowed') : accept(found);
  };
}

function wholeNumber(min: number, max: number = Number.MAX_SAFE_INTEGER): Check<number> {
  return (value, path) => {
    if (typeof value !== 'number') return refuse(path, 'wrong-type');
    const fits = Number.isSafeInteger(value) && value >= min && value <= max;
    return fits ? accept(value) : refuse(path, 'not-allowed');
  };
}

const flag: Check<boolean> = (value, path) =>
  typeof value === 'boolean' ? accept(value) : refuse(path, 'wrong-type');

const confirmed: Check<true> = (value, path) => {
  if (typeof value !== 'boolean') return refuse(path, 'wrong-type');
  return value ? accept(value) : refuse(path, 'not-allowed');
};

const duration: Check<number | Unknown> = (value, path) =>
  value === 'unknown' ? accept(value) : wholeNumber(0)(value, path);

function nullable<T>(check: Check<T>): Check<T | null> {
  return (value, path) => (value === null ? accept(null) : check(value, path));
}

// Lists and objects

function list<T>(check: Check<T>, max: number, min = 0): Check<T[]> {
  return (value, path) => {
    if (!Array.isArray(value)) return refuse(path, 'wrong-type');
    const { length } = value;
    if (length > max) return refuse(path, 'too-many');
    if (length < min) return refuse(path, 'not-allowed');
    const items: T[] = [];
    for (let index = 0; index < length; index += 1) {
      const item = check(value[index], entryIn(path, index));
      if (!item.ok) return item;
      items.push(item.value);
    }
    return accept(items);
  };
}

/** Every role at most once, so a longer list always has a repeated or unknown entry. */
const roles: Check<ApprovalRule['approvers']> = (value, path) => {
  const checked = list(oneOf(...ROLES), Number.POSITIVE_INFINITY)(value, path);
  if (!checked.ok) return checked;
  const repeated = checked.value.findIndex((role, index) => checked.value.indexOf(role) !== index);
  return repeated === -1 ? checked : refuse(entryIn(path, repeated), 'not-allowed');
};

/** A copy of the fields, so that each is read only once. `null` when the value is not an object. */
function fieldsOf(value: unknown): Map<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return new Map<string, unknown>(Object.entries(value));
}

function checkFields<T>(given: Map<string, unknown>, fields: Fields<T>, path: Path): Checked<T> {
  for (const name of given.keys()) {
    if (Object.hasOwn(fields, name)) continue;
    const field = fieldIn(path, name);
    // A secret can be sent as a name by mistake, and a refusal must not repeat it.
    return refuse(field !== null && redact(name) !== name ? null : field, 'unknown-field');
  }
  const result: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(fields as AnyFields)) {
    const value = given.get(name);
    if (value === undefined) {
      if (typeof field === 'function') return refuse(fieldIn(path, name), 'missing');
      continue;
    }
    const check = typeof field === 'function' ? field : field.optional;
    const checked = check(value, fieldIn(path, name));
    if (!checked.ok) return checked;
    result[name] = checked.value;
  }
  return accept(result as T);
}

function object<T>(fields: Fields<T>): Check<T> {
  return (value, path) => {
    const given = fieldsOf(value);
    return given === null ? refuse(path, 'wrong-type') : checkFields(given, fields, path);
  };
}

/** An object whose other fields depend on the one called `tag`, which is therefore checked first. */
function tagged<Tag extends string, T extends Record<Tag, string>>(
  tag: Tag,
  variants: { [V in T[Tag]]: Fields<Extract<T, Record<Tag, V>>> },
): Check<T> {
  const known = oneOf(...(Object.keys(variants) as T[Tag][]));
  return (value, path) => {
    const given = fieldsOf(value);
    if (given === null) return refuse(path, 'wrong-type');
    const chosen = given.get(tag);
    if (chosen === undefined) return refuse(fieldIn(path, tag), 'missing');
    const variant = known(chosen, fieldIn(path, tag));
    if (!variant.ok) return variant;
    return checkFields<T>(given, variants[variant.value] as unknown as Fields<T>, path);
  };
}

/** Adds a rule that needs more than one field. */
function withRule<T, U>(check: Check<T>, rule: (value: T) => Checked<U>): Check<U> {
  return (value, path) => {
    const checked = check(value, path);
    return checked.ok ? rule(checked.value) : checked;
  };
}

// Parts of requests

const channel = oneOf(...CHANNELS);
const agentClient = oneOf(...AGENT_CLIENTS);
const role = oneOf(...ROLES);
const taskGlobs = list(glob, LIMITS.leaseGlobs);
const nothing = object<Record<string, never>>({});

const retention = tagged<'keep', Retention>('keep', {
  days: {
    keep: oneOf('days'),
    days: wholeNumber(LIMITS.retentionDays.min, LIMITS.retentionDays.max),
  },
  'until-deleted': { keep: oneOf('until-deleted') },
});

const approvalRule = object<ApprovalRule>({ requiredFor: roles, approvers: roles });

const SETTINGS = {
  roomName: line(LIMITS.roomName),
  failMode: oneOf(...FAIL_MODES),
  retention: object<RetentionSettings>({ events: retention, content: retention }),
  protectedPaths: list(glob, LIMITS.protectedPaths),
  approvalPolicy: object<ApprovalPolicy>({
    destructive: approvalRule,
    'protected-path': approvalRule,
    'lease-break': approvalRule,
    'role-change': approvalRule,
  }),
  briefTokenBudget: wholeNumber(LIMITS.briefTokens.min, LIMITS.briefTokens.max),
} satisfies Fields<RoomSettings>;

const cap = nullable(wholeNumber(0, LIMITS.capPerDay));
const caps = object<UsageCaps>({ toolCallsPerDay: cap, approvalsPerDay: cap });

const toolOutcome = object<ToolOutcome>({
  callId: id,
  toolName: line(LIMITS.toolName),
  paths: nullable(list(path, LIMITS.paths)),
  durationMs: duration,
  offline: flag,
  occurredAt: time,
});

const reported = <K extends ReportableKind>(kind: K, data: Check<EventData[K]>) => ({
  clientEventId: id,
  kind: oneOf(kind),
  data,
  subagentId: nullable(id),
  correlationId: id,
  causationId: nullable(id),
  model,
});

const reportedEvent = tagged<'kind', ReportedEvent>('kind', {
  'prompt.submitted': reported(
    'prompt.submitted',
    object({ promptHash: saltedHash, characters: wholeNumber(0) }),
  ),
  'turn.ended': reported('turn.ended', nothing),
  'tool.completed': reported('tool.completed', toolOutcome),
  'tool.failed': reported('tool.failed', toolOutcome),
  'subagent.ended': reported('subagent.ended', object({ sessionId: id, subagentId: id })),
});

const claimGlobs = withRule(list(glob, LIMITS.leaseGlobs, 1), (globs) =>
  isLonger(globs.join(''), LIMITS.claimGlobs) ? refuse('globs', 'too-long') : accept(globs),
);

type ApprovalRequest = RequestOf<'POST /v1/approvals'>;
type RequestedSubject = Extract<ApprovalRequest, { subject: unknown }>['subject'];

const requestedSubject = tagged<'actionClass', RequestedSubject>('actionClass', {
  'lease-break': { actionClass: oneOf('lease-break'), leaseId: id },
  'role-change': { actionClass: oneOf('role-change'), memberId: id, role },
});

// Endpoints

/** The body of every endpoint. `null` when it takes none. */
const REQUESTS: {
  readonly [E in Endpoint]: RequestOf<E> extends null ? null : Check<RequestOf<E>>;
} = {
  'GET /v1/health': null,
  'POST /v1/room': object({ setupCode: code, ownerName: memberName, settings: object(SETTINGS) }),
  'POST /v1/join': object({ inviteCode: code }),
  'POST /v1/dashboard/links': nothing,
  'GET /v1/status': null,

  'POST /v1/sessions': object<RequestOf<'POST /v1/sessions'>>({
    sessionId: id,
    client: agentClient,
    model,
    channel: { optional: channel },
    worktree: nullable(worktree),
    branch: nullable(branch),
  }),
  'POST /v1/sessions/{id}/subagents': object({ subagentId: id, parentSubagentId: nullable(id) }),
  'POST /v1/sessions/{id}/end': object({ leases: oneOf('release', 'pending') }),

  'POST /v1/decide': withRule(
    object<RequestOf<'POST /v1/decide'>>({
      callId: id,
      callHash: saltedHash,
      toolName: line(LIMITS.toolName),
      action: oneOf(...TOOL_ACTIONS),
      paths: nullable(list(path, LIMITS.paths)),
      outsideRepo: flag,
      destructive: nullable(oneOf(...DESTRUCTIVE_OPERATIONS)),
      leases: list(object<LeaseProof>({ leaseId: id, fence: wholeNumber(1) }), LIMITS.leaseRefs),
    }),
    // A write names its paths, or says that they are all outside the repository (D-120, 3).
    (body) => {
      const { action, paths, outsideRepo } = body;
      const unnamed = paths === null || (paths.length === 0 && !outsideRepo);
      return action === 'write' && unnamed ? refuse('paths', 'not-allowed') : accept(body);
    },
  ),
  'POST /v1/events': object({ events: list(reportedEvent, LIMITS.eventsPerBatch) }),
  'GET /v1/events': null,

  'GET /v1/leases': null,
  'POST /v1/leases': object<RequestOf<'POST /v1/leases'>>({
    globs: claimGlobs,
    minutes: { optional: wholeNumber(1, LIMITS.leaseMinutes.max) },
    taskId: { optional: id },
  }),
  'DELETE /v1/leases/{id}': null,
  'POST /v1/leases/{id}/break': object<RequestOf<'POST /v1/leases/{id}/break'>>({
    approvalId: { optional: id },
  }),

  'GET /v1/approvals': null,
  'GET /v1/approvals/{id}': null,
  'POST /v1/approvals': withRule(
    object<{ callId?: Id; subject?: RequestedSubject }>({
      callId: { optional: id },
      subject: { optional: requestedSubject },
    }),
    ({ callId, subject }): Checked<ApprovalRequest> => {
      if (subject === undefined) {
        return callId === undefined ? refuse('callId', 'missing') : accept({ callId });
      }
      return callId === undefined ? accept({ subject }) : refuse('subject', 'not-allowed');
    },
  ),
  'POST /v1/approvals/{id}/decision': object({ decision: oneOf('approved', 'denied') }),

  'GET /v1/brief': null,
  'GET /v1/goal': null,
  'PUT /v1/goal': object({ text: filledText(LIMITS.goalText) }),
  'GET /v1/decisions': null,
  'POST /v1/decisions': object<RequestOf<'POST /v1/decisions'>>({
    title: line(LIMITS.title),
    text: longText(LIMITS.itemText),
    supersedes: { optional: id },
  }),

  'GET /v1/tasks': null,
  'GET /v1/tasks/{id}': null,
  'POST /v1/tasks': object<RequestOf<'POST /v1/tasks'>>({
    title: line(LIMITS.title),
    text: { optional: longText(LIMITS.itemText) },
    globs: { optional: taskGlobs },
    assigneeId: { optional: id },
  }),
  'PATCH /v1/tasks/{id}': withRule(
    object<RequestOf<'PATCH /v1/tasks/{id}'>>({
      title: { optional: line(LIMITS.title) },
      text: { optional: longText(LIMITS.itemText) },
      state: { optional: oneOf(...TASK_STATES) },
      globs: { optional: taskGlobs },
      branch: { optional: nullable(branch) },
      assigneeId: { optional: nullable(id) },
      expectedAssigneeId: { optional: nullable(id) },
    }),
    (body) => {
      if ((body.assigneeId === undefined) === (body.expectedAssigneeId === undefined)) {
        return accept(body);
      }
      return refuse(body.assigneeId === undefined ? 'assigneeId' : 'expectedAssigneeId', 'missing');
    },
  ),

  'GET /v1/handoffs': null,
  'POST /v1/handoffs': object<RequestOf<'POST /v1/handoffs'>>({
    to: object<HandoffRecipient>({ memberId: id, client: nullable(agentClient) }),
    channel: { optional: channel },
    draftedBy: oneOf('member', 'agent'),
    confirmedByMember: confirmed,
    done: longText(LIMITS.itemText),
    remaining: longText(LIMITS.itemText),
    openQuestions: longText(LIMITS.itemText),
    taskId: { optional: id },
    branch: { optional: branch },
    commit: { optional: commit },
    worktree: { optional: worktree },
    leaseIds: { optional: list(id, LIMITS.leaseRefs) },
  }),
  'POST /v1/handoffs/{id}/accept': nothing,

  'GET /v1/nudges': null,
  'POST /v1/nudges': object<RequestOf<'POST /v1/nudges'>>({
    toMemberId: id,
    text: filledText(LIMITS.nudgeText),
    channel: { optional: channel },
  }),
  'POST /v1/nudges/read': object({ nudgeIds: list(id, LIMITS.nudgeIds) }),

  'GET /v1/members': null,
  'POST /v1/members': object<RequestOf<'POST /v1/members'>>({
    name: memberName,
    role,
    caps: { optional: caps },
  }),
  'PATCH /v1/members/{id}': object<RequestOf<'PATCH /v1/members/{id}'>>({
    name: { optional: memberName },
    role: { optional: role },
    caps: { optional: caps },
    approvalId: { optional: id },
  }),
  'POST /v1/members/{id}/invites': nothing,
  'POST /v1/members/{id}/revoke': nothing,
  'POST /v1/members/{id}/forget': nothing,

  'GET /v1/settings': null,
  'PATCH /v1/settings': object<Partial<RoomSettings>>({
    roomName: { optional: SETTINGS.roomName },
    failMode: { optional: SETTINGS.failMode },
    retention: { optional: SETTINGS.retention },
    protectedPaths: { optional: SETTINGS.protectedPaths },
    approvalPolicy: { optional: SETTINGS.approvalPolicy },
    briefTokenBudget: { optional: SETTINGS.briefTokenBudget },
  }),
  'GET /v1/export': null,
};

/** Stands in for the value of a parameter that was sent twice. */
const REPEATED = Symbol('repeated');

/** A query parameter: may be left out, and may be sent once. */
function param<T>(check: Check<T>): { optional: Check<T> } {
  return {
    optional: (value, path) =>
      value === REPEATED ? refuse(path, 'not-allowed') : check(value, path),
  };
}

/** A whole number written as text. */
function numeral(min: number, max: number): Check<number> {
  const inRange = wholeNumber(min, max);
  return (value, path) =>
    typeof value === 'string' && /^[1-9][0-9]*$/.test(value)
      ? inRange(Number(value), path)
      : refuse(path, 'bad-format');
}

const trueOrFalse: Check<boolean> = (value, path) =>
  value === 'true' || value === 'false' ? accept(value === 'true') : refuse(path, 'bad-format');

const page = {
  cursor: param(code),
  limit: param(numeral(1, LIMITS.pageSize)),
};

/** The parameters of every endpoint that takes any. */
const QUERIES: {
  readonly [E in Endpoint as QueryOf<E> extends null ? never : E]: Fields<QueryOf<E>>;
} = {
  'GET /v1/events': {
    after: param(id),
    limit: page.limit,
    order: param(oneOf('oldest', 'newest')),
  },
  'GET /v1/approvals': {
    ...page,
    state: param(oneOf(...APPROVAL_STATES)),
    actionClass: param(oneOf(...ACTION_CLASSES)),
  },
  'GET /v1/brief': {
    budget: param(numeral(LIMITS.briefTokens.min, LIMITS.briefTokens.max)),
    since: param(code),
  },
  'GET /v1/decisions': page,
  'GET /v1/tasks': {
    ...page,
    state: param(oneOf(...TASK_STATES)),
    assigneeId: param(id),
    branch: param(branch),
  },
  'GET /v1/handoffs': {
    ...page,
    state: param(oneOf(...HANDOFF_STATES)),
    to: param(oneOf('me')),
  },
  'GET /v1/nudges': { ...page, unread: param(trueOrFalse) },
};

/** `body` is the parsed JSON, or `undefined` when the request has no body. */
export function parseRequest<E extends Endpoint>(
  endpoint: E,
  body: unknown,
): Checked<RequestOf<E>> {
  const check = REQUESTS[endpoint] as Check<RequestOf<E>> | null;
  if (check !== null) return guarded(() => check(body, ''));
  return body === undefined || body === null
    ? accept(null as RequestOf<E>)
    : refuse(null, 'not-allowed');
}

/** `entries` are the decoded parameters in the order they were sent, such as a `URLSearchParams`. */
export function parseQuery<E extends Endpoint>(
  endpoint: E,
  entries: Iterable<readonly [string, string]>,
): Checked<QueryOf<E>> {
  return guarded((): Checked<QueryOf<E>> => {
    const queries: Partial<Record<Endpoint, object>> = QUERIES;
    const fields = queries[endpoint];
    const given = new Map<string, unknown>();
    for (const [name, value] of entries) given.set(name, given.has(name) ? REPEATED : value);
    const checked = checkFields(given, (fields ?? {}) as Fields<QueryOf<E>>, '');
    return fields === undefined && checked.ok ? accept(null as QueryOf<E>) : checked;
  });
}

/** An id from the path of a request. `field` is what a refusal calls it. */
export function parseId(field: string, value: unknown): Checked<Id> {
  return value === undefined ? refuse(field, 'missing') : id(value, field);
}

/** What the headers say about a request. */
export interface RequestContext {
  version: string;
  client: Exclude<EventClient, 'server'>;
  /** `null` when a person is acting, not an agent. */
  sessionId: Id | null;
  subagentId: Id | null;
  correlationId: Id | Unknown;
  causationId: Id | null;
  model: string | Unknown;
}

const callingClient = oneOf(...AGENT_CLIENTS, 'cli', 'dashboard');

/** `headers` has lowercase names, as Node gives them. Headers we do not use are ignored. */
export function parseHeaders(
  headers: Readonly<Record<string, string | undefined>>,
): Result<RequestContext, Failure<'versionMismatch' | 'invalidInput'>> {
  return guarded(() => {
    const read = (name: string) => headers[name.toLowerCase()];
    const header = <T, D>(name: string, check: Check<T>, otherwise: D): Checked<T | D> => {
      const value = read(name);
      return value === undefined ? accept(otherwise) : check(value, name);
    };

    const version = checkVersion(read(HEADERS.version));
    if (!version.ok) return version;
    const sender = read(HEADERS.client);
    if (sender === undefined) return refuse(HEADERS.client, 'missing');
    const client = callingClient(sender, HEADERS.client);
    if (!client.ok) return client;
    const sessionId = header(HEADERS.session, id, null);
    if (!sessionId.ok) return sessionId;
    const subagentId = header(HEADERS.subagent, id, null);
    if (!subagentId.ok) return subagentId;
    const correlationId = header(HEADERS.correlation, id, 'unknown');
    if (!correlationId.ok) return correlationId;
    const causationId = header(HEADERS.causation, id, null);
    if (!causationId.ok) return causationId;
    const usedModel = header(HEADERS.model, model, 'unknown');
    if (!usedModel.ok) return usedModel;
    return {
      ok: true,
      value: {
        version: version.value,
        client: client.value,
        sessionId: sessionId.value,
        subagentId: subagentId.value,
        correlationId: correlationId.value,
        causationId: causationId.value,
        model: usedModel.value,
      },
    };
  });
}

const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

/** The same major version, and a minor version that this one already has. */
function checkVersion(version: string | undefined): Result<string, Failure<'versionMismatch'>> {
  const mismatch = (requestVersion: string | null, upgrade: 'client' | 'server') => ({
    ok: false as const,
    code: 'versionMismatch' as const,
    params: { serverVersion: API_VERSION, requestVersion, upgrade },
  });
  const parts = VERSION.exec(version ?? '');
  if (version === undefined || parts === null) return mismatch(null, 'client');
  const [ourMajor, ourMinor] = API_VERSION.split('.').map(Number) as [number, number];
  const major = Number(parts[1]);
  if (major < ourMajor) return mismatch(version, 'client');
  if (major > ourMajor || Number(parts[2]) > ourMinor) return mismatch(version, 'server');
  return { ok: true, value: version };
}
