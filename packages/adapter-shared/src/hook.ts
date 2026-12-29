/**
 * KC-220, KC-221, KC-224, KC-241, issue #88. Shared room hook handling.
 *
 * Purity: I/O. Calls the room server through `koalacode/client`, and reads and writes `stateDir`.
 * Reads: the payload it is given, the repository of its room (the one `locate` gives, else the one
 * around its `cwd`), and `stateDir`. The connection comes from `connect`. It reads no
 * configuration, token file or transcript.
 *
 */
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  describeFailure,
  FAIL_MODES,
  type FailMode,
  type LeaseProof,
  LIMITS,
  parseId,
  type ReportedEvent,
  type RequestOf,
  type ResponseOf,
} from '@koalacode/core';
import { block, clean, marked, oneLine } from '@koalacode/mcp';
import {
  type Client,
  type ClientError,
  type ClientOptions,
  type ClientResult,
  createClient,
  createSend,
} from 'koalacode/client';
import { type Classification, canonical, classify, peopleOnlyCall } from './classify.ts';
import { describe, findRoot, placer } from './repo.ts';
import { fileName, openStore, type Store } from './state.ts';

export interface Deps {
  createClient?: typeof createClient;
  /**
   * The room of the repository at `root`. `notConnected` means it has none. Any other code means the
   * room cannot be used. An adapter that finds its repository another way may ignore `root`.
   */
  connect: (
    root: string,
  ) => Promise<
    | { ok: true; value: Pick<ClientOptions, 'serverUrl' | 'token' | 'allowPlainHttp'> }
    | { ok: false; code: string }
  >;
  env: Readonly<Record<string, string | undefined>>;
  stateDir: string;
  /** Milliseconds since 1970. */
  now: () => number;
  randomId: () => string;
  /** One deadline for the whole hook. */
  timeoutMs?: number;
}

export interface HookResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const DEFAULT_TIMEOUT_MS = 800;
const send = createSend();
/** Claude Code cuts `additionalContext` here, so we stay under it. */
const CONTEXT_CHARS = 10_000;
const NOTE_CHARS = 500;
/** What a prompt keeps back for a nudge when the brief's changes would fill everything. */
const NUDGE_CHARS = 1_500;
const silent = (): HookResult => ({ exitCode: 0, stdout: '', stderr: '' });
const answer = (hookEventName: string, fields: object): HookResult => ({
  ...silent(),
  stdout: JSON.stringify({ hookSpecificOutput: { hookEventName, ...fields } }),
});
const BLOCKED: HookResult = {
  exitCode: 2,
  stdout: '',
  stderr: 'koalacode could not check this tool call, so it was blocked. Run `koala doctor`.\n',
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string => parseId('id', value).ok;
interface Payload {
  sessionId: string;
  cwd: string;
  agentId: string | undefined;
  raw: Record<string, unknown>;
}

function parse(text: string): Payload {
  const raw: unknown = JSON.parse(text);
  if (!isObject(raw)) throw new Error('payload');
  const { session_id: sessionId, cwd, agent_id: agentId } = raw;
  if (!isId(sessionId) || typeof cwd !== 'string' || cwd === '') throw new Error('payload');
  if (agentId !== undefined && !isId(agentId)) throw new Error('payload');
  return { sessionId, cwd, agentId, raw };
}

interface Session {
  hashSalt: string;
  failMode: FailMode;
}

type Unreachable = 'no-connection' | 'timeout' | 'server-error';
const reasonOf = (error: ClientError): Unreachable | undefined =>
  error.code === 'roomUnreachable'
    ? ((error.params as { reason?: Unreachable }).reason ?? 'server-error')
    : undefined;

/** A hook call's repository root, and what `connect` said for it. */
export interface Found {
  root: string;
  connection: Awaited<ReturnType<Deps['connect']>>;
}

/** Everything one hook run needs to talk to the room and remember things. */
function open(
  deps: Deps,
  { root, connection }: Found,
  payload: Payload,
  deadline: AbortSignal,
  platform: 'claude-code' | 'codex',
) {
  const { sessionId, agentId, raw } = payload;
  const store: Store = openStore(
    platform === 'codex' ? join(deps.stateDir, platform) : deps.stateDir,
  );
  const room = join('rooms', fileName(root));
  // The server and the token say which room this is. Only a hash of them reaches the disk.
  const joined = connection.ok
    ? fileName(JSON.stringify([connection.value.serverUrl, connection.value.token]))
    : undefined;
  // A session can move between rooms, and nothing saved for one may reach another. Within a room it
  // and its sub-agents go on wherever they are. Leases, queues and salts are also per repository.
  const shared = join('sessions', fileName(sessionId), fileName(JSON.stringify([joined])));
  const folder = join(shared, 'roots', fileName(root));

  const session = (): Session | undefined => {
    const saved = store.read(folder, 'session');
    const failMode = FAIL_MODES.find((mode) => mode === saved?.['failMode']);
    const hashSalt = saved?.['hashSalt'];
    if (typeof hashSalt !== 'string' || !failMode) return undefined;
    return { hashSalt, failMode };
  };

  /** The room's last known mode. A room never reached is closed. */
  const knownMode = (): FailMode | undefined => {
    const known = store.read(room);
    const sameRoom = joined === undefined || known?.['joined'] === joined;
    const mode = FAIL_MODES.find((each) => sameRoom && each === known?.['failMode']);
    return mode;
  };

  const model = () => {
    // Only what this hook was told: an earlier model may no longer be the one in use.
    const given = raw['model'];
    return typeof given === 'string' && /^[\x20-\x7e]{1,120}$/.test(given) ? given : 'unknown';
  };

  /** The client's id for the current prompt. It is absent before the first one. */
  const correlationId = () => {
    const given = raw[platform === 'codex' ? 'turn_id' : 'prompt_id'];
    return isId(given) ? given : undefined;
  };

  const timedOut = {
    ok: false,
    error: { code: 'roomUnreachable', params: { reason: 'timeout' }, message: '', next: '' },
  } as const;
  const timeout = new Promise<typeof timedOut>((resolve) =>
    deadline.addEventListener('abort', () => resolve(timedOut), { once: true }),
  );
  const client = (acting: {
    sessionId?: string;
    subagentId?: string | undefined;
    model?: string;
  }): Client => {
    if (!connection.ok) {
      const failure = { code: 'roomUnreachable', params: {}, message: '', next: '' } as const;
      return { call: async () => ({ ok: false, error: failure }) };
    }
    const api = (deps.createClient ?? createClient)({
      ...connection.value,
      client: platform,
      correlationId: correlationId(),
      model: model(),
      ...acting,
      ...(platform === 'codex' && (acting.model ?? model()) === 'unknown'
        ? { model: undefined }
        : {}),
      timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      // Not `fetch`: a process's first `fetch` takes about 40 ms longer (KC-224).
      fetch: (url, init) =>
        send(url, {
          ...init,
          signal: AbortSignal.any([deadline, init.signal]),
        }),
    });
    return {
      call: async (endpoint, ...args) =>
        deadline.aborted ? timedOut : Promise.race([api.call(endpoint, ...args), timeout]),
    };
  };
  const me = () => client({ sessionId, subagentId: agentId });

  /** The worktree and branch the session works in. A Codex session outside a repository has none. */
  const here = () =>
    platform === 'codex' && !existsSync(join(root, '.git'))
      ? { worktree: null, branch: null }
      : describe(root);

  /** Starts or resumes the session, and saves what later hooks need. */
  async function register(): Promise<ClientResult<ResponseOf<'POST /v1/sessions'>>> {
    // Inside a sub-agent the payload names the sub-agent's model, not the session's.
    const own = agentId === undefined ? model() : 'unknown';
    const body = { sessionId, client: platform, model: own, ...here() };
    const result = await client({ model: own }).call('POST /v1/sessions', { body });
    if (!result.ok) return result;
    const { hashSalt, failMode: mode } = result.value;
    if (typeof hashSalt !== 'string' || !FAIL_MODES.includes(mode)) {
      throw new Error('unexpected session');
    }
    store.write({ hashSalt, failMode: mode }, folder, 'session');
    store.write({ joined, failMode: mode }, room);
    store.write({}, shared, 'started');
    return result;
  }

  const started = () => store.read(shared, 'started') !== undefined;
  const registered = (id: string) => store.read(shared, 'subagents', fileName(id)) !== undefined;

  /** The session is over for every repository it worked in, so none keeps its leases. */
  const forgetLeases = () => {
    for (const each of store.list(join(shared, 'roots'))) {
      const leases = join(shared, 'roots', each, 'leases');
      for (const name of store.list(leases)) store.remove(leases, name);
    }
  };

  async function registerSubagent(subagentId: string) {
    // Sent as the main session, whose model this hook may not have been told.
    const result = await client({ sessionId, model: 'unknown' }).call(
      'POST /v1/sessions/{id}/subagents',
      {
        id: sessionId,
        body: { subagentId, parentSubagentId: null },
      },
    );
    if (result.ok) store.write({}, shared, 'subagents', fileName(subagentId));
    return result;
  }

  /** For `principalUnresolved`: the room may never have heard of this session or sub-agent. */
  async function introduce(): Promise<boolean> {
    if (!(await register()).ok) return false;
    return agentId === undefined || (await registerSubagent(agentId)).ok;
  }

  return {
    ...payload,
    platform,
    shared,
    connected: connection.ok,
    connectionCode: connection.ok ? undefined : connection.code,
    store,
    folder,
    root,
    here,
    session,
    knownMode,
    failMode: (): FailMode => knownMode() ?? 'closed',
    model,
    correlationId,
    client,
    me,
    register,
    started,
    forgetLeases,
    registered,
    registerSubagent,
    introduce,
  };
}
export type Run = ReturnType<typeof open>;

const unresolved = (result: ClientResult<unknown>) =>
  !result.ok && result.error.code === 'principalUnresolved';

/** Calls the room, introducing the session first if the room does not know it. */
async function knownCall<T>(run: Run, call: () => Promise<ClientResult<T>>) {
  const first = await call();
  if (!unresolved(first) || !(await run.introduce())) return first;
  return call();
}

const hmac = (salt: string, text: string) =>
  `hmac-sha256:${createHmac('sha256', salt).update(text).digest('hex')}`;

/**
 * What `callHash` covers. The folder is the one the call runs in, from the repository root: the same
 * command elsewhere can act on other files. A Bash `description` is the model's note about a command and changes
 * nothing it does, so an approved command still matches when the note is reworded.
 *
 * For a destructive command, `worktree` is the root of the clone or worktree it runs in, as the hook
 * found it. Another worktree of the same repository has the same folders but other work in them, so an
 * approval there must not fit. Other calls leave it out, so they match wherever the clone is.
 */
function hashed(
  toolName: string,
  input: Record<string, unknown>,
  folder: string | null,
  worktree: string | null,
): unknown {
  const place = worktree === null ? [folder] : [folder, worktree];
  if (toolName !== 'Bash') return [toolName, input, ...place];
  const { description: _, ...rest } = input;
  return [toolName, rest, ...place];
}

function toolCall(deps: Deps, run: Run) {
  const { tool_name: toolName, tool_input: input, tool_use_id: useId } = run.raw;
  if (typeof toolName !== 'string' || toolName === '' || !isObject(input)) {
    throw new Error('payload');
  }
  const callId = isId(useId) ? useId : deps.randomId();
  return { toolName, input, callId };
}

// Events

function queue(run: Run, event: ReportedEvent) {
  const offline = 'offline' in event.data ? { ...event.data, offline: true } : event.data;
  const name = fileName(event.clientEventId);
  run.store.write({ ...event, data: offline }, run.folder, 'queue', name);
}

async function report(
  deps: Deps,
  run: Run,
  what: Pick<ReportedEvent, 'kind' | 'data'>,
  original?: Pick<ReportedEvent, 'correlationId' | 'model' | 'subagentId' | 'clientEventId'>,
): Promise<void> {
  const event = {
    ...what,
    clientEventId: deps.randomId(),
    subagentId: run.agentId ?? null,
    correlationId: run.correlationId() ?? 'unknown',
    causationId: null,
    model: run.model(),
    ...original,
  } as ReportedEvent;
  if (!run.session()) await run.register();
  const result = await knownCall(run, () =>
    run.me().call('POST /v1/events', { body: { events: [event] } }),
  );
  // Without the connection settings there is no telling which room an event is for.
  const offline = !result.ok && reasonOf(result.error) && run.connected;
  if (offline && run.failMode() === 'open') queue(run, event);
}

/** Sends what was kept while the room was out of reach. The ids make a second send harmless. */
async function flush(run: Run) {
  const names = run.store.list(join(run.folder, 'queue')).slice(0, 100);
  const events = names.flatMap((name) => {
    const event = run.store.read(run.folder, 'queue', name);
    return event ? [event as unknown as ReportedEvent] : [];
  });
  if (events.length === 0) return;
  const result = await run.client({ sessionId: run.sessionId }).call('POST /v1/events', {
    body: { events },
  });
  // A batch the room can never take would otherwise block the queue for good.
  if (result.ok || result.error.code === 'invalidInput') {
    for (const name of names) run.store.remove(run.folder, 'queue', name);
  }
}

// Context

/** Room text as a delimited block that fits, keeping the closing line when it has to cut. */
function notes(value: object, names: ReadonlyMap<string, string>, max: number): string {
  const text = block(value, names, max);
  if (text.length <= max) return text;
  const lines = text.split('\n');
  const end = lines.pop() ?? '';
  const more = '  | (cut here. Call room_brief for the rest.)';
  const kept = text.slice(0, max - end.length - more.length - 2);
  return [kept.slice(0, kept.lastIndexOf('\n')), more, end].join('\n');
}

/**
 * A brief budget, in tokens, whose text fits in `max` characters once each line is prefixed. The
 * server counts about four characters a token, and the prefixes and frame need the rest.
 */
const budgetFor = (max: number) =>
  Math.min(LIMITS.briefTokens.max, Math.max(LIMITS.briefTokens.min, Math.floor(max / 5)));

const shownLength = (brief: ResponseOf<'GET /v1/brief'>, max: number) =>
  typeof brief.text === 'string' ? block({ brief: brief.text }, new Map(), max).length : 0;

/**
 * Asks for a brief that fits in `max` characters. `budget` can only lower the room's, and the server
 * drops the oldest items to meet it, saying how many it left out. When the prefixes still make it
 * too long, it asks once more with a budget lowered by as much as it was over.
 */
async function fittingBrief(run: Run, since: string | undefined, max: number) {
  const ask = (budget: number) =>
    knownCall(run, () =>
      run
        .me()
        .call('GET /v1/brief', { query: since === undefined ? { budget } : { budget, since } }),
    );
  const budget = budgetFor(max);
  const first = await ask(budget);
  if (!first.ok) return first;
  const length = shownLength(first.value, max);
  if (length <= max || budget === LIMITS.briefTokens.min) return first;
  const second = await ask(budgetFor(Math.floor((budget * 5 * max * 0.9) / length)));
  return second.ok ? second : first;
}

/**
 * The cursor always moves past a brief asked for with `fittingBrief`: that is as short as the room
 * can make it, so asking again would only repeat it (KC-220 B2). What the server left out, and any
 * line cut here, the agent can still read with `room_brief`.
 */
function briefNotes(run: Run, brief: ResponseOf<'GET /v1/brief'>, max: number): string {
  if (typeof brief.text !== 'string') return '';
  if (isId(brief.cursor)) run.store.write({ cursor: brief.cursor }, run.folder, 'cursor');
  return brief.text === '' ? '' : notes({ brief: brief.text }, new Map(), max);
}

/**
 * KC-241. Switching tools: a member hands their work to themselves in the other client, and that
 * client's session takes it over when it starts. Only the member's own handoffs, addressed to this
 * client by name, are taken, and only where they name no other branch or worktree. A teammate's
 * handoff is never taken without the member, who accepts it with `koala handoff accept`.
 */
function ownSwitches(run: Run, started: ResponseOf<'POST /v1/sessions'>) {
  // The session takes the leases over, so a sub-agent never does it for it.
  if (run.agentId !== undefined) return [];
  const { worktree, branch } = run.here();
  return started.handoffs.filter(
    (handoff) =>
      handoff.state === 'open' &&
      handoff.onBehalfOf === `human:${started.me.id}` &&
      handoff.to.memberId === started.me.id &&
      handoff.to.client === run.platform &&
      (handoff.branch === null || handoff.branch === branch) &&
      (handoff.worktree === null || handoff.worktree === worktree),
  );
}

/** The space for what the handoffs say, so that the brief always has room too. */
const SWITCH_CHARS = CONTEXT_CHARS / 2;
const SWITCH_PART_CHARS = NOTE_CHARS * 2;

/** True when `block` would shorten a string in `value`. */
const cut = (value: unknown): boolean =>
  typeof value === 'string'
    ? Array.from(clean(value, Number.MAX_SAFE_INTEGER)).length > SWITCH_PART_CHARS
    : Array.isArray(value) && value.some(cut);

/**
 * Accepts the handoffs from `ownSwitches`, oldest first, and says what happened. A refused accept
 * (another session was first) is left to the brief. One the room did not answer may have been taken
 * over all the same, so its text is shown without saying that the claims are held (KC-241).
 */
async function takeOver(run: Run, started: ResponseOf<'POST /v1/sessions'>): Promise<string> {
  const holder = `agent:${run.platform}:${run.sessionId}`;
  const taken: object[] = [];
  const unconfirmed: object[] = [];
  for (const handoff of ownSwitches(run, started).reverse()) {
    const accepted = await run
      .me()
      .call('POST /v1/handoffs/{id}/accept', { id: handoff.id, body: {} });
    const { id, createdBy, onBehalfOf, createdAt, done, remaining, openQuestions } = handoff;
    const { taskId, branch, commit } = handoff;
    const item = {
      handoff: id,
      createdBy,
      onBehalfOf,
      createdAt,
      done,
      remaining,
      openQuestions,
      taskId,
      branch,
      commit,
    };
    if (!accepted.ok) {
      if (reasonOf(accepted.error) === undefined) continue;
      // The room did not answer, so the deadline has passed: the rest stay open for a later start.
      unconfirmed.push(item);
      break;
    }
    const leases = accepted.value.leases.filter(
      (lease) => lease.holder === holder && lease.state === 'live' && isId(lease.id),
    );
    for (const { id: leaseId, fence } of leases) {
      run.store.write({ leaseId, fence }, run.folder, 'leases', fileName(leaseId));
    }
    taken.push({ ...item, claims: leases.flatMap((lease) => lease.globs) });
  }
  const names = new Map([[started.me.id, started.me.name]]);
  const shortened = [...taken, ...unconfirmed].some((item) => Object.values(item).some(cut));
  const cutLine = shortened ? 'Long parts are cut. Call read_handoffs for the full text.' : '';
  const parts = (items: object[], intro: string, max: number) => {
    if (items.length === 0) return '';
    // Newest first, so the latest work survives when the block must shrink.
    const newest = [...items].reverse();
    for (let count = newest.length; count > 0; count -= 1) {
      const more =
        count === newest.length ? '' : `\n${newest.length - count} more: call read_handoffs.`;
      const text = `${intro}\n${block({ items: newest.slice(0, count) }, names, SWITCH_PART_CHARS)}${more}`;
      if (text.length <= max) return text;
    }
    return `${intro} Call read_handoffs to see them.`;
  };
  const doubt = parts(
    unconfirmed,
    `koalacode: the room did not confirm that this session took over a handoff you wrote to yourself for ${run.platform}. Its claims may not be held. Call read_handoffs to check.`,
    // At most one item: alone it may use the whole share, beside taken ones half of it.
    (taken.length === 0 ? SWITCH_CHARS : SWITCH_CHARS / 2) - cutLine.length - 1,
  );
  const sure = parts(
    taken,
    `koalacode: this session took over ${taken.length} handoff(s) you wrote to yourself for ${run.platform}, with their claims.`,
    SWITCH_CHARS - doubt.length - cutLine.length - 2,
  );
  return [sure, doubt, cutLine].filter((text) => text !== '').join('\n');
}

async function sessionStart(run: Run): Promise<HookResult> {
  const started = await run.register();
  if (!started.ok) return silent();
  const switched = await takeOver(run, started.value);
  const max = CONTEXT_CHARS - (switched === '' ? 0 : switched.length + 2);
  const brief = await fittingBrief(run, undefined, max);
  const shown = brief.ok ? briefNotes(run, brief.value, max) : '';
  const context = [switched, shown].filter((text) => text !== '').join('\n\n');
  await flush(run);
  return context === '' ? silent() : answer('SessionStart', { additionalContext: context });
}

async function nudgeNotes(run: Run, max: number): Promise<string> {
  const unread = await knownCall(run, () =>
    run.me().call('GET /v1/nudges', { query: { unread: true } }),
  );
  if (!unread.ok || !Array.isArray(unread.value.items) || unread.value.items.length === 0) {
    return '';
  }
  const status = await run.me().call('GET /v1/status');
  const members = status.ok ? status.value.members : [];
  const names = new Map(members.map((member) => [member.id, member.name]));
  // Only what is shown is marked read. The rest comes with the next prompt.
  let count = unread.value.items.length;
  let text = block({ items: unread.value.items }, names, NOTE_CHARS);
  while (text.length > max && count > 1) {
    count -= 1;
    text = block({ items: unread.value.items.slice(0, count) }, names, NOTE_CHARS);
  }
  if (text.length > max) return '';
  const nudgeIds = unread.value.items.slice(0, count).map((nudge) => nudge.id);
  await run.me().call('POST /v1/nudges/read', { body: { nudgeIds } });
  return text;
}

async function userPrompt(deps: Deps, run: Run): Promise<HookResult> {
  const prompt = run.raw['prompt'];
  if (typeof prompt !== 'string') throw new Error('payload');
  if (!run.session() && !(await run.register()).ok) return silent();

  const cursor = run.store.read(run.folder, 'cursor')?.['cursor'];
  const max = run.platform === 'claude-code' ? CONTEXT_CHARS - NUDGE_CHARS : CONTEXT_CHARS / 2;
  const brief = await fittingBrief(run, isId(cursor) ? cursor : undefined, max);
  // A cursor the room no longer accepts is forgotten, and the next prompt gets the whole brief.
  if (!brief.ok && ['notFound', 'invalidInput'].includes(brief.error.code)) {
    run.store.remove(run.folder, 'cursor');
  }
  const changes = brief.ok ? briefNotes(run, brief.value, max) : '';
  const nudges = await nudgeNotes(run, CONTEXT_CHARS - changes.length - 2);

  const session = run.session();
  if (session) {
    const promptHash = hmac(session.hashSalt, prompt);
    const characters = Array.from(prompt).length;
    await report(deps, run, { kind: 'prompt.submitted', data: { promptHash, characters } });
  }
  if (brief.ok) await flush(run);
  const context = [changes, nudges].filter((part) => part !== '').join('\n\n');
  return context === '' ? silent() : answer('UserPromptSubmit', { additionalContext: context });
}

// PreToolUse

const deny = (reason: string) =>
  answer('PreToolUse', { permissionDecision: 'deny', permissionDecisionReason: reason });

function refuse(
  error: { code: string; params?: object; message?: unknown; next?: unknown },
  blockCall = deny,
) {
  const text = [error.message, error.next].filter((part) => typeof part === 'string').join(' ');
  const callId = (error.params as { callId?: unknown } | undefined)?.callId;
  const ask = isId(callId) ? ` To ask, call request_approval with callId ${callId}.` : '';
  // The message can hold names and globs that members chose.
  const note = oneLine(text, NOTE_CHARS);
  const why = note ? ` ${marked(note)}` : '';
  return blockCall(`The room refused this.${why}${ask}`);
}

function offline(
  run: Run,
  reason: Unreachable,
  read: boolean,
  allowed = silent,
  blockCall = deny,
): HookResult {
  const failMode = run.failMode();
  if (failMode === 'open' || (failMode === 'open-reads' && read)) return allowed();
  const { message, next } = describeFailure({
    code: 'roomUnreachable',
    params: { reason, failMode },
  });
  return blockCall(`${message} ${next}`);
}

type Verdict = 'allow' | ClientError;

async function decide(run: Run, body: RequestOf<'POST /v1/decide'>): Promise<Verdict> {
  const result = await run.me().call('POST /v1/decide', { body });
  if (!result.ok) return result.error;
  const reply = result.value as { decision?: unknown; error?: unknown };
  if (reply.decision === 'allow') return 'allow';
  const error = isObject(reply.error) ? reply.error : {};
  return {
    code: typeof error['code'] === 'string' ? error['code'] : 'unknown',
    params: isObject(error['params']) ? error['params'] : {},
    message: typeof error['message'] === 'string' ? error['message'] : '',
    next: typeof error['next'] === 'string' ? error['next'] : '',
  };
}

const heldLeases = (run: Run): LeaseProof[] =>
  run.store.list(join(run.folder, 'leases')).flatMap((name) => {
    const { leaseId, fence } = run.store.read(run.folder, 'leases', name) ?? {};
    return isId(leaseId) && typeof fence === 'number' ? [{ leaseId, fence }] : [];
  });

/** Saves the leases the room says this session holds. */
async function fetchLeases(run: Run): Promise<boolean> {
  const result = await run.me().call('GET /v1/leases');
  if (!result.ok) return false;
  const holder = `agent:${run.platform}:${run.sessionId}`;
  const mine = result.value.items.filter(
    (lease) => lease.holder === holder && lease.state === 'live' && isId(lease.id),
  );
  for (const { id: leaseId, fence } of mine) {
    run.store.write({ leaseId, fence }, run.folder, 'leases', fileName(leaseId));
  }
  return mine.length > 0;
}

/** Adds this session's ids to koalacode's own tools, whatever the model put there. */
async function ownTool(run: Run, input: Record<string, unknown>): Promise<HookResult> {
  if (!run.session()) await run.register();
  if (run.agentId !== undefined && !run.registered(run.agentId)) {
    await run.registerSubagent(run.agentId);
  }
  return identified(run, input);
}
export function identified(run: Run, input: Record<string, unknown>): HookResult {
  const { koala_session_id: _session, koala_subagent_id: _subagent, ...rest } = input;
  const subagent = run.agentId === undefined ? {} : { koala_subagent_id: run.agentId };
  return answer('PreToolUse', {
    ...(run.platform === 'codex' ? { permissionDecision: 'allow' } : {}),
    updatedInput: { ...rest, koala_session_id: run.sessionId, ...subagent },
  });
}

export async function gate(
  run: Run,
  call: ReturnType<typeof toolCall>,
  what: Classification,
  allowed: () => HookResult,
): Promise<HookResult> {
  const { toolName, input, callId } = call;
  const deep = what.paths?.findIndex((path) => path.split('/').length > LIMITS.pathParts) ?? -1;
  if (deep >= 0)
    return deny(
      `Path ${deep + 1} exceeds the limit of ${LIMITS.pathParts} parts. Shorten that path or retry the other files separately.`,
    );
  // A write names its files, or is all outside the repository (D-120, 3). One on the repository's
  // own folder names neither, and the room would refuse it as bad input. Say why here instead.
  const unnamed = what.paths === null || (what.paths.length === 0 && !what.outsideRepo);
  if (what.action === 'write' && unnamed)
    return deny(
      'This would change the repository folder itself, not a file in it, so koalacode blocked it. Name the files to change instead.',
    );
  const read = what.action === 'read';
  const stopped = (error: ClientError) => {
    const reason = reasonOf(error);
    return reason ? offline(run, reason, read, allowed) : refuse(error);
  };

  if (!run.session()) {
    const started = await run.register();
    if (!started.ok) return stopped(started.error);
  }
  if (run.agentId && !run.registered(run.agentId)) {
    const result = await run.registerSubagent(run.agentId);
    if (!result.ok) {
      const reason = reasonOf(result.error);
      if (reason) return offline(run, reason, read, allowed);
      const { message, next } = describeFailure({
        code: 'principalUnresolved',
        params: { reason: 'unknown-subagent' },
      });
      return deny(`${message} ${next}`);
    }
  }
  const folder = placer(run.root, run.cwd)('.', true);
  /** Built for each question: registering again can change the salt, and leases change. */
  const request = () => {
    const session = run.session();
    if (!session) throw new Error('state');
    const worktree = what.destructive === null ? null : run.root;
    const callHash = hmac(session.hashSalt, canonical(hashed(toolName, input, folder, worktree)));
    return { callId, callHash, toolName, ...what, leases: heldLeases(run) };
  };

  let verdict = await decide(run, request());
  /** Once the room has refused, no answer to a second question does not undo it. */
  const again = async () => {
    const next = await decide(run, request());
    if (next === 'allow' || !reasonOf(next)) verdict = next;
  };
  const code = () => (verdict === 'allow' ? undefined : verdict.code);
  if (code() === 'principalUnresolved' && (await run.introduce())) await again();
  if (code() === 'leaseRequired' && (await fetchLeases(run))) await again();
  if (verdict !== 'allow' && verdict.code === 'staleFence') {
    const { leaseId } = verdict.params as { leaseId?: unknown };
    if (isId(leaseId)) run.store.remove(run.folder, 'leases', fileName(leaseId));
  }
  return verdict === 'allow' ? allowed() : stopped(verdict);
}

// The rest

async function toolDone(
  deps: Deps,
  run: Run,
  kind: 'tool.completed' | 'tool.failed',
  paths?: Classification['paths'],
): Promise<HookResult> {
  const { toolName, input, callId } = toolCall(deps, run);
  const duration = run.raw['duration_ms'];
  const data = {
    callId,
    toolName,
    paths: paths !== undefined ? paths : classify(toolName, input, placer(run.root, run.cwd)).paths,
    durationMs:
      typeof duration === 'number' && duration >= 0 ? Math.round(duration) : ('unknown' as const),
    offline: false,
    occurredAt: new Date(deps.now()).toISOString(),
  };
  await report(deps, run, { kind, data });
  return silent();
}

async function sessionEnd(run: Run): Promise<HookResult> {
  if (!run.started()) return silent();
  const result = await run.client({ sessionId: run.sessionId }).call('POST /v1/sessions/{id}/end', {
    id: run.sessionId,
    body: { leases: 'pending' },
  });
  if (result.ok) run.forgetLeases();
  return silent();
}

/** Issue #131. The people-only `koala` command a `PreToolUse` payload runs, as `peopleOnlyIn` says. */
function peopleOnly(stdinText: string): string | null {
  try {
    const raw: unknown = JSON.parse(stdinText);
    if (!isObject(raw)) return null;
    const { tool_name: toolName, tool_input: input } = raw;
    return typeof toolName === 'string' && isObject(input) ? peopleOnlyCall(toolName, input) : null;
  } catch {
    return null;
  }
}

/** What the agent is told. It names no room, member or approval. */
export function peopleOnlyReason(name: string): string {
  const what =
    name === ''
      ? 'This may run a people-only `koala` command'
      : `\`koala ${name}\` is for people only`;
  return `${what}, so koalacode blocked it. A person must run it themselves, in their own terminal. An agent never runs it, also not through env, sh -c or another wrapper. Tell your person what you need instead.`;
}

export async function dispatch(
  event: string,
  stdinText: string,
  deps: Deps,
  platform: Run['platform'],
  handle: (event: string, deps: Deps, run: Run) => Promise<HookResult>,
  failed: () => HookResult,
  /**
   * Which repository the call is for, asking `lookup` for each folder it tries. Without it,
   * `connect` is asked once and the repository is the one around the payload's `cwd`.
   */
  locate?: (
    stdinText: string,
    lookup: (root: string) => Promise<Found['connection']>,
  ) => Promise<Found>,
): Promise<HookResult> {
  // Before the room is looked up: it is refused in any repository, the room's or not.
  const people = event === 'PreToolUse' ? peopleOnly(stdinText) : null;
  if (people !== null) return deny(peopleOnlyReason(people));
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const late = new Promise<{ ok: false; code: string }>((done) => {
      deadline.signal.addEventListener('abort', () => done({ ok: false, code: 'timeout' }));
    });
    const lookup = (root: string) =>
      Promise.race([
        deps.connect(root).catch(() => ({ ok: false as const, code: 'failed' })),
        late,
      ]);
    const found = locate ? await locate(stdinText, lookup) : undefined;
    const connection = found ? found.connection : await lookup(process.cwd());
    if (!connection.ok && connection.code === 'notConnected') return silent();
    const payload = parse(stdinText);
    const root = found ? found.root : findRoot(payload.cwd);
    const run = open(deps, { root, connection }, payload, deadline.signal, platform);
    return await handle(event, deps, run);
  } catch {
    // The cause is not shown: it could hold tool input or the token.
    return failed();
  } finally {
    clearTimeout(timer);
  }
}

export {
  type Classification,
  destructiveIn,
  isReadTool,
  located,
  PEOPLE_ONLY,
  type Place,
  peopleOnlyCall,
  peopleOnlyIn,
  quoted,
  toolPath,
} from './classify.ts';
export { findRoot, real } from './repo.ts';
export { findRoom, type Lookup } from './room.ts';
export { fileName } from './state.ts';
export {
  answer,
  BLOCKED,
  classify,
  deny,
  isId,
  isObject,
  offline,
  ownTool,
  placer,
  reasonOf,
  refuse,
  report,
  sessionEnd,
  sessionStart,
  silent,
  toolCall,
  toolDone,
  userPrompt,
};
