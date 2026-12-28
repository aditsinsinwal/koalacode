/**
 * KC-224. KC-226. KC-233. KC-265. KC-267. Issue #81. Issue #85. Pure data. Reads only the literal changes below,
 * one per fresh copy.
 */
import type { Mutant } from '../../scripts/kit/mutants.ts';

function change(
  id: string,
  gate: string,
  module: string,
  search: string,
  replacement: string,
  description: string,
  test: string,
): Mutant {
  return {
    id: `cli.${id}`,
    gate,
    file: `packages/cli/src/client/${module}.ts`,
    search,
    replacement,
    description,
    test: `packages/cli/test/${test}.test.ts`,
  };
}

export const sendMutants = [
  change(
    'send.size',
    'answer size limit',
    'http',
    'if (size > maxBytes) fail(new AnswerTooLarge());',
    'if (size < 0) fail(new AnswerTooLarge());',
    'Read an answer of any size.',
    'http',
  ),
  change(
    'send.timeout',
    'request timeout',
    'http',
    "init.signal.addEventListener('abort', onAbort, { once: true });",
    '',
    'Ignore the timeout once the request has started.',
    'http',
  ),
  change(
    'send.certificate',
    'certificate check',
    'http',
    'request(target, { method: init.method, headers, agent })',
    'request(target, { method: init.method, headers, agent, rejectUnauthorized: false })',
    'Accept any certificate.',
    'http',
  ),
  change(
    'send.extra-ca',
    'certificate check',
    'http',
    "await import('node:https')",
    "await Promise.all([import('node:https'), import('node:tls')]).then(([https, tls]) => ({ request: (url: URL, options: object) => https.request(url, { ...options, ca: tls.rootCertificates }) }))",
    'Trust only the bundled roots, ignoring NODE_EXTRA_CA_CERTS.',
    'http',
  ),
  change(
    'send.redirect',
    'no redirects',
    'http',
    'if (REDIRECTS.has(res.statusCode ?? 0)) {',
    'if (false) {',
    'Treat a redirect as an ordinary answer.',
    'http',
  ),
  change(
    'send.too-large-kind',
    'connection errors',
    'index',
    "error instanceof AnswerTooLarge ? 'server-error' : 'no-connection'",
    "'no-connection'",
    'Report a too-large answer as a failed connection.',
    'http',
  ),
  change(
    'plain-http',
    'plain http only to loopback',
    'index',
    "(url.protocol === 'http:' && (loopback || options.allowPlainHttp === true))",
    "url.protocol === 'http:'",
    'Send the token over plain http to any host.',
    'client',
  ),
  change(
    'send.proxy',
    'no proxy',
    'http',
    'request(target, { method: init.method, headers, agent })',
    'request(target, { method: init.method, headers })',
    "Use Node's default agent, which follows a proxy named in the environment.",
    'http',
  ),
  change(
    'send.hostname',
    'certificate check',
    'http',
    'request(target, { method: init.method, headers, agent })',
    'request(target, { method: init.method, headers, agent, checkServerIdentity: () => undefined })',
    'Accept a trusted certificate for another name.',
    'http',
  ),
  change(
    'send.size-boundary',
    'answer size limit',
    'http',
    'if (size > maxBytes) fail(new AnswerTooLarge());',
    'if (size >= maxBytes) fail(new AnswerTooLarge());',
    'Refuse an answer of exactly the limit.',
    'http',
  ),
  change(
    'send.default-limit',
    'answer size limit',
    'http',
    'export const ANSWER_BYTES = 4 * 1024 * 1024;',
    'export const ANSWER_BYTES = Number.POSITIVE_INFINITY;',
    'No limit unless one is given.',
    'http',
  ),
  change(
    'send.closed',
    'connection errors',
    'http',
    "req.on('close', () => fail(new TypeError('the connection closed')));",
    '',
    'Wait forever for an answer that has no body.',
    'http',
  ),
  ...[
    ['cli', 'packages/cli/test/proxy.test.ts'],
    ['mcp', 'packages/mcp/test/main.test.ts'],
  ].map(
    ([user = '', test = '']): Mutant => ({
      id: `cli.client-fetch.${user}`,
      gate: 'no proxy',
      file: 'packages/cli/src/client/index.ts',
      search: 'options.fetch ?? SEND',
      replacement: 'options.fetch ?? globalThis.fetch',
      description: `Send the ${user} requests with fetch, which can follow a proxy (issue #85).`,
      test,
    }),
  ),
  {
    id: 'cli.client-fetch.init',
    gate: 'no proxy',
    file: 'packages/cli/src/init.ts',
    search: 'createClient({ ...options, serverUrl, token: setup.value })',
    replacement:
      'createClient({ ...options, serverUrl, token: setup.value, fetch: globalThis.fetch })',
    description: 'Send the setup code with fetch, which can follow a proxy (issue #85).',
    test: 'packages/cli/test/proxy.test.ts',
  },
  {
    id: 'cli.client-fetch.init-owner',
    gate: 'no proxy',
    file: 'packages/cli/src/init.ts',
    search:
      "const options = { client: 'cli', timeoutMs: 10_000, correlationId: randomUUID() } as const;",
    replacement:
      "const options = { client: 'cli', timeoutMs: 10_000, correlationId: randomUUID(), fetch: globalThis.fetch } as const;",
    description: 'Send every init request, with the owner token, by fetch (issue #85).',
    test: 'packages/cli/test/proxy.test.ts',
  },
  {
    id: 'cli.client-fetch.everyday',
    gate: 'no proxy',
    file: 'packages/cli/src/everyday.ts',
    search: '        timeoutMs: 10000,\n',
    replacement: '        timeoutMs: 10000,\n        fetch: globalThis.fetch,\n',
    description: 'Send the everyday commands with fetch, which can follow a proxy (issue #85).',
    test: 'packages/cli/test/proxy.test.ts',
  },
  ...['claude-code', 'codex'].map(
    (adapter): Mutant => ({
      id: `cli.hook-fetch.${adapter}`,
      gate: 'hooks send with createSend',
      file: 'packages/adapter-shared/src/hook.ts',
      search: 'send(url, {',
      replacement: 'fetch(url, {',
      description: 'Send the hook requests with fetch again.',
      test: `packages/adapter-${adapter}/test/hooks.test.ts`,
    }),
  ),
];

export const joinMutants: Mutant[] = [
  {
    id: 'cli.join.timeout',
    gate: 'join deadline',
    file: 'packages/cli/src/join.ts',
    search: 'timeoutMs: timeoutMs ?? TIMEOUT_MS',
    replacement: 'timeoutMs: TIMEOUT_MS',
    description: 'Ignore the deadline the command was given (issue #68).',
    test: 'packages/cli/test/join.test.ts',
  },
];

export const idMutants = [
  change(
    'id.path',
    'ids checked as core does',
    'index',
    "parseId('id', args.id).ok",
    "/^[A-Za-z0-9_-]{1,64}$/.test(args.id ?? '')",
    'Send a path id that redaction would change.',
    'client',
  ),
  change(
    'id.header',
    'ids checked as core does',
    'index',
    'parseId(name, value).ok',
    '/^[A-Za-z0-9_-]{1,64}$/.test(value)',
    'Send a session, sub-agent or correlation id that redaction would change.',
    'client',
  ),
];

const session = (id: string, search: string, replacement: string, description: string): Mutant => ({
  id: `cli.session.${id}`,
  gate: 'people-only commands refuse agent shells',
  file: 'packages/cli/src/session.ts',
  search,
  replacement,
  description,
  test: 'packages/cli/test/framework.test.ts',
});

export const sessionMutants = [
  session(
    'child-marker',
    "  'CLAUDE_CODE_CHILD_SESSION',\n] as const;",
    '] as const;',
    'a shell with only CLAUDE_CODE_CHILD_SESSION is taken for a person',
  ),
  session(
    'marker-value',
    'has(CLAUDE_MARKERS)',
    "CLAUDE_MARKERS.some((name) => env[name] === '1' || name === 'CLAUDE_CODE_SESSION_ID' && env[name] !== undefined)",
    'only the value 1 counts as a Claude Code marker',
  ),
  session(
    'core-id',
    "parseId('sessionId', sessionId).ok",
    '/^[A-Za-z0-9_-]{1,64}$/.test(sessionId)',
    'a session id that redaction would change is sent',
  ),
  session(
    'plugin-marker',
    'return has(PLUGIN_MARKERS)',
    'return false',
    'a plugin hook with only the plugin variables is taken for a person',
  ),
  session(
    'codex-next',
    "if (has(CODEX_MARKERS)) return { ok: false, code: 'agentShell' };",
    "if (has(CODEX_MARKERS)) return { ok: false, code: 'sessionUnusable' };",
    'a Codex shell is told to start a new session',
  ),
];

/** KC-233: the everyday room commands. */
function command(
  module: string,
  gate: string,
  search: string,
  replacement: string,
  description: string,
): Mutant {
  return {
    id: `cli.${gate}`,
    gate,
    search,
    replacement,
    description,
    file: `packages/cli/src/${module}.ts`,
    test: `packages/cli/test/${module}.test.ts`,
  };
}
export const commandMutants = [
  command(
    'everyday',
    'people',
    '    peopleOnly,',
    '    peopleOnly: false,',
    'Allow agents to attempt approval decisions.',
  ),
  command(
    'everyday',
    'attribution',
    'context.session.sessionId',
    'undefined',
    'Drop the acting session.',
  ),
  command(
    'transfer',
    'confirmation',
    "action !== 'send' || !flags['confirm']",
    "action !== 'send'",
    'Share without confirmation.',
  ),
  command(
    'transfer',
    'recipient',
    'matches.length === 1 ? matches[0] : undefined',
    'matches[0] ?? status.value.me',
    'Guess a missing recipient.',
  ),
  command('transfer', 'client', "flags['client'] ?? null", 'null', 'Ignore the intended client.'),
  command('memory', 'goal', "action !== 'set'", 'false', 'Allow unknown goal writes.'),
  command('memory', 'decision', "action !== 'add'", 'false', 'Allow unknown decision writes.'),
  command('memory', 'state', 'next !== state', 'false', 'Drop invalid state from an edit.'),
  command('memory', 'empty', '!Object.keys(body).length', 'false', 'Send an empty update.'),
  command(
    'memory',
    'create',
    "action === 'add' && title === undefined && state === undefined",
    "action === 'add'",
    'Ignore unsupported create flags.',
  ),
  command(
    'transfer',
    'agent-handoff',
    "if (action === 'send' && session?.kind === 'agent') {",
    'if (false) {',
    'Let an agent send a handoff as confirmed by the member.',
  ),
  command(
    'everyday',
    'indent',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text the mutant changes
    'display(item, `${indent}  `).slice(indent.length + 2))',
    'display(item))',
    'Line later lines of a text up with the fields, so text can pass for a field.',
  ),
  command('everyday', 'escape-values', '.map(printable)', '', 'Print room values as they came.'),
  command(
    'everyday',
    'escape-labels',
    'printable(label)',
    'label',
    'Print room labels as they came.',
  ),
  command(
    'everyday',
    'wrap',
    'text: context.columns ? wrap(text, context.columns) : text,',
    'text,',
    'long lines reach the terminal unbroken, so it breaks them at column 0',
  ),
  command(
    'everyday',
    'wrap-indent',
    "const indent = ' '.repeat(",
    "const indent = ''.repeat(",
    'broken lines continue at column 0',
  ),
  command(
    'everyday',
    'wrap-cells',
    "const cells = character > '~' ? 2 : 1;",
    'const cells = 1;',
    'wide characters count as one cell, so lines pass the edge',
  ),
  command(
    'everyday',
    'wrap-depth',
    '+ 4, columns - 2',
    '+ 0, columns - 2',
    'broken lines continue at the depth of their field, so room text passes for a field',
  ),
  {
    id: 'cli.wrap-width',
    gate: 'wrap-width',
    file: 'packages/cli/src/main.ts',
    search:
      'columns: process.stdout.isTTY\n    ? process.stdout.columns\n    : process.stderr.isTTY\n      ? process.stderr.columns\n      : undefined,',
    replacement: 'columns: undefined,',
    description: 'the executable passes no width, so nothing is wrapped in a real terminal',
    test: 'packages/cli/test/everyday.test.ts',
  },
  {
    id: 'cli.wrap-pager',
    gate: 'wrap-pager',
    file: 'packages/cli/src/main.ts',
    search: '? process.stderr.columns',
    replacement: '? undefined',
    description: 'output piped to a pager is not wrapped',
    test: 'packages/cli/test/everyday.test.ts',
  },
];

/** KC-261: docs/troubleshooting.md quotes the sentences the code prints. */
function sentence(id: string, file: string, search: string, replacement: string): Mutant {
  return {
    id: `cli.sentence.${id}`,
    gate: 'troubleshooting quotes printed sentences',
    file,
    search,
    replacement,
    description:
      'A printed sentence changes, and the troubleshooting page still quotes the old one.',
    test: 'packages/cli/test/troubleshooting.test.ts',
  };
}
export const sentenceMutants = [
  sentence(
    'token-missing',
    'packages/cli/src/errors.ts',
    "'Your sign-in for this room is no longer stored on this computer.'",
    "'Your sign-in for this room is gone from this computer.'",
  ),
];

/** KC-243: `koala watch`. */
function watching(id: string, search: string, replacement: string, description: string): Mutant {
  return {
    id: `cli.watch.${id}`,
    gate: 'koala watch',
    file: 'packages/cli/src/watch.ts',
    search,
    replacement,
    description,
    test: 'packages/cli/test/watch.test.ts',
  };
}
export const watchMutants = [
  watching(
    'people',
    '    peopleOnly: true,',
    '    peopleOnly: false,',
    'Watch in an agent session.',
  ),
  watching(
    'own-request',
    '.filter((a) => a.onBehalfOf !== mine || alone)',
    '',
    'Tell a member about requests that are not theirs to decide.',
  ),
  watching(
    'alone',
    "const alone = members.length === 1 && members[0]?.id === me.id && me.role !== 'viewer';",
    'const alone = false;',
    'Never tell the one active member about their own requests.',
  ),
  watching(
    'handoff-recipient',
    'if (handoff.to.memberId === me.id) found.push',
    'found.push',
    'Tell a member about handoffs to someone else.',
  ),
  watching('cursor', 'if (seen.has(key)) continue;', '', 'Show the same item on every read.'),
  watching(
    'retry-after',
    'retryAfterMs(result.error) ?? interval * 2',
    'interval',
    'Read again at the usual interval while the room asks us to wait.',
  ),
  watching(
    'backoff',
    'Math.min(interval * 2 ** Math.min(failures, 10), MAX_BACKOFF_MS)',
    'interval',
    'Keep reading an unreachable room at the usual interval.',
  ),
  watching(
    'interval',
    "const interval = intervalMs(flags['interval']);",
    'const interval = intervalMs(undefined);',
    'Ignore --interval.',
  ),
  watching('strip', ".replace(/\\p{C}/gu, '')", '', 'Pass control characters to the notifier.'),
  watching(
    'one-line',
    ".replace(/[\\s\\p{Zl}\\p{Zp}]+/gu, ' ')",
    '',
    'Keep line breaks in room text.',
  ),
  watching(
    'truncate',
    'return characters.length > max ?',
    'return false ?',
    'Pass room text of any length to the notifier.',
  ),
  watching(
    'shell',
    'execFile(program, args, {',
    "execFile('/bin/sh', ['-c', [program, ...args].join(' ')], {",
    'Run the notifier through a shell.',
  ),
  watching(
    'osascript-argv',
    '[...OSASCRIPT, n.title, n.body]',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text the mutant writes
    '[\'-e\', `display notification "${n.body}" with title "${n.title}"`]',
    'Write room text into the AppleScript source.',
  ),
  watching('markup', 'markup(n.body)', 'n.body', 'Let room text be read as notify-send markup.'),
  watching(
    'print-fallback',
    "if (result === 'shown' || signal.aborted) return;",
    "if (result !== 'failed' || signal.aborted) return;",
    'Drop a notice when there is no tool to show it.',
  ),
  watching(
    'flood',
    'result.notices.slice(0, MAX_NOTICES)',
    'result.notices',
    'Show every notice of a flood.',
  ),
  watching(
    'sigint',
    "process.once('SIGINT', stop);",
    '',
    'Ctrl-C kills the watch instead of ending it cleanly.',
  ),
  watching(
    'dispose',
    '    stopper.dispose();',
    '',
    'Keep the Ctrl-C handler after the watch ends.',
  ),
  watching(
    'refusal',
    'return { ok: false, error: roomError(result.error) };',
    'wait = interval;',
    'Keep reading after the room refuses the token.',
  ),
  watching(
    'find-program',
    'const program = findProgram(tool, env);',
    'const program: string | undefined = tool;',
    'Run the notifier by its bare name, so a relative PATH entry finds one in the repository.',
  ),
  watching(
    'notifier-timeout',
    'signal, timeout: timeoutMs, windowsHide',
    'signal, windowsHide',
    'Wait for a hanging notifier for ever.',
  ),
  watching(
    'notifier-stop',
    '{ env, signal, timeout',
    '{ env, timeout',
    'Leave a running notifier behind when the watch ends.',
  ),
  watching(
    'sleep-stop',
    'await delay(ms, undefined, { signal });',
    'await delay(ms);',
    'Finish the whole wait after the watch is stopped.',
  ),
  watching('reset', '        failures = 0;', '', 'Keep the long waits after the room is back.'),
  watching(
    'recovered',
    "if (failures > 0) err('The room is reachable again.\\n');",
    '',
    'Never say that the room is back.',
  ),
  watching(
    'backoff-cap',
    'MAX_BACKOFF_MS));',
    'MAX_WAIT_MS));',
    'Wait up to an hour for an unreachable room, past the 30 minutes a handoff stays pending.',
  ),
  watching(
    'retry-cap',
    'return Math.min(Math.ceil(seconds) * 1000, MAX_WAIT_MS);',
    'return Math.ceil(seconds) * 1000;',
    'Wait as long as the room says, however long.',
  ),
  watching(
    'viewer',
    " && me.role !== 'viewer'",
    '',
    'Tell a viewer alone in the room about requests it cannot decide.',
  ),
  watching(
    'private',
    "handoff.channel === 'shared' ?",
    'true ?',
    'Show the text of a private handoff, which can appear on a locked screen.',
  ),
  watching('sigterm', "  process.once('SIGTERM', stop);", '', 'SIGTERM kills the watch.'),
  watching(
    'missing-told',
    "if (result === 'missing' && !toldMissing) {",
    'if (false) {',
    'Print instead of notifying without saying why.',
  ),
  {
    id: 'cli.watch.redact',
    gate: 'koala watch',
    file: 'packages/cli/src/cli.ts',
    search: 'stdout: (text) => io.stdout(redact(text)),',
    replacement: 'stdout: io.stdout,',
    description: 'Print what a command writes while it runs without hiding tokens.',
    test: 'packages/cli/test/watch.test.ts',
  },
];

/** KC-265: `koala dashboard` prints a one-time sign-in link, and nothing else holds its code. */
function dashboard(
  id: string,
  file: string,
  search: string,
  replacement: string,
  description: string,
  test = 'dashboard',
): Mutant {
  return {
    id: `cli.dashboard.${id}`,
    gate: 'koala dashboard prints only its one-time link',
    file: `packages/cli/src/${file}.ts`,
    search,
    replacement,
    description,
    test: `packages/cli/test/${test}.test.ts`,
  };
}
export const dashboardMutants = [
  dashboard(
    'version',
    'client/index',
    "'Koala-Version': NEEDS[endpoint] ?? CONTRACT,",
    "'Koala-Version': CONTRACT,",
    'Ask for a link with version 1.0, which a 1.3 room refuses.',
  ),
  dashboard(
    'version-all',
    'client/index',
    "'Koala-Version': NEEDS[endpoint] ?? CONTRACT,",
    "'Koala-Version': '1.3',",
    'Send 1.3 with every request, so an older room refuses them all.',
  ),
  dashboard(
    'people',
    'dashboard',
    '  peopleOnly: true,',
    '  peopleOnly: false,',
    "Let an agent's shell ask for a link, which would put it in the transcript.",
  ),
  dashboard(
    'shape',
    'dashboard',
    'const CODE = /^dash_[A-Za-z0-9_-]{32,256}$/;',
    'const CODE = /^[^]+$/;',
    'Print a code of any shape.',
  ),
  dashboard(
    'shape-length',
    'dashboard',
    '[A-Za-z0-9_-]{32,256}$/;',
    '[A-Za-z0-9_-]{1,256}$/;',
    'Print a code shorter than any the server makes.',
  ),
  dashboard(
    'token',
    'dashboard',
    "code.includes('kc_') || isToken(code)",
    'isToken(code)',
    'Print a code that holds a room token.',
  ),
  dashboard(
    'expiry',
    'dashboard',
    'link === undefined || !timestamp(expiresAt)',
    'link === undefined',
    'Print a link whose end the room did not say.',
  ),
  dashboard(
    'base',
    'dashboard',
    '/dashboard/sign-in?code=',
    '/dashboard/sign-in?c=',
    'Print a link that is not the documented one.',
  ),
  dashboard(
    'saved-url',
    'dashboard',
    'const link = signInLink(base, code);',
    'const link = signInLink(serverUrl, code);',
    'Build the link from the saved address as it is, with its trailing slash.',
  ),
  dashboard(
    'refusal',
    'dashboard',
    'if (!result.ok) return { ok: false, error: refusal(result.error) };',
    "if (!result.ok) return { ok: false, error: localError('internal') };",
    "Hide the room's reason for a refusal.",
  ),
  dashboard(
    'old-server',
    'dashboard',
    "if (code !== 'notFound' ||",
    'if (true ||',
    'Tell someone on a 1.1 or 1.2 room that the server does not offer this, not that it is too old.',
  ),
  dashboard(
    'notice',
    'dashboard',
    'notice: DASHBOARD_NOTICE } };',
    "notice: '' } };",
    'Print the link without saying it works once, ends and must not be shared.',
  ),
  dashboard(
    'json',
    'cli',
    'io.stdout(json ? ',
    'io.stdout(false ? ',
    'Print text where --json asks for JSON.',
  ),
  dashboard(
    'unredacted',
    'cli',
    'const { signIn } = outcome;',
    'const signIn = JSON.parse(redact(JSON.stringify(outcome.signIn)));',
    'Hide the code in the one link that must hold it.',
  ),
  dashboard(
    'redact',
    'cli',
    "\n    .replace(DASHBOARD_CODE, 'dash_[redacted]');",
    ';',
    'Show a dashboard code that a refusal echoes.',
  ),
  dashboard(
    'redact-names',
    'cli',
    'dash_[\\w-]{32,}/g;',
    'dash_[\\w-]*/g;',
    'Hide every name that contains dash_, such as src/dash_board.',
  ),
  dashboard(
    'proxy',
    'dashboard',
    'timeoutMs: context.timeoutMs ?? 10_000,',
    'timeoutMs: context.timeoutMs ?? 10_000, fetch: globalThis.fetch,',
    'Ask for the link with fetch, which can follow a proxy (issue #85).',
    'proxy',
  ),
];

/** KC-264: `koala revoke`. */
function revoke(
  id: string,
  search: string,
  replacement: string,
  description: string,
  file = 'revoke',
): Mutant {
  return {
    id: `cli.revoke.${id}`,
    gate: 'koala revoke',
    file: `packages/cli/src/${file}.ts`,
    search,
    replacement,
    description,
    test:
      id === 'client-fetch'
        ? 'packages/cli/test/proxy.test.ts'
        : 'packages/cli/test/revoke.test.ts',
  };
}
export const revokeMutants = [
  revoke('people', '  peopleOnly: true,', '  peopleOnly: false,', 'An agent shell may revoke.'),
  revoke(
    'unknown',
    'matches.length === 1 ? matches[0] : undefined',
    'matches[0] ?? items[1]',
    'Guess a member when the name matches nobody.',
  ),
  revoke(
    'ambiguous',
    'if (matches.length > 1)',
    'if (false)',
    'Take the first of two members with the same name.',
  ),
  revoke('by-id', 'byId.length > 0 ? byId : ', '', 'Match only by name, never by id.'),
  revoke(
    'forgotten',
    "items.filter((item) => item.state !== 'forgotten')",
    'items',
    'Revoke a forgotten member, who is no longer an item.',
  ),
  revoke(
    'name-check',
    'if (!MEMBER_NAME.test(member.name))',
    'if (false)',
    'Print whatever name the server sent, escape sequences and tokens included.',
  ),
  revoke(
    'self',
    'if (member.id === me.id)',
    'if (false)',
    'Let the owner revoke the token it needs.',
  ),
  revoke(
    'sole-owner',
    'otherOwner\n            ?',
    'true\n            ?',
    'Tell a sole owner to ask another owner.',
  ),
  revoke(
    'network-first',
    '    if (!base.ok) return base;\n',
    '',
    'Revoke before a bad --network is refused.',
  ),
  revoke(
    'confirm-skip',
    'const agreed = await prompt.confirm(',
    'const agreed = { ok: true as const, value: true } ?? prompt.confirm(',
    'Revoke without asking or --yes.',
  ),
  revoke(
    'confirm-decline',
    'if (!agreed.value) return',
    'if (false) return',
    'Revoke after the person answered no.',
  ),
  revoke(
    'no-revoke',
    "const revoked = await client.call('POST /v1/members/{id}/revoke', { id: member.id, body: {} });",
    'const revoked = { ok: true as const, value: { tokensRevoked: 0 } };',
    'Issue a new invite without revoking the old token.',
  ),
  revoke(
    'revoke-denied',
    "if (error.code !== 'roomUnreachable') return { ok: false, error };",
    "if (error.code !== 'roomUnreachable') return { ok: false, error: { ...error, message: 'The old token no longer works.' } };",
    'Say the token no longer works when the room refused to revoke it.',
  ),
  revoke(
    'revoke-unknown',
    "if (error.code !== 'roomUnreachable') return { ok: false, error };",
    'return { ok: false, error };',
    'Hide that a lost revoke answer leaves the outcome unknown.',
  ),
  revoke(
    'count',
    'if (count === 0)',
    'if (false)',
    'Claim an old token was revoked from someone who never joined.',
  ),
  revoke(
    'invite-failed',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text the mutant changes
    ': `${done} The new invite link could not be issued. ${cause.message}`,',
    ': cause.message,',
    'Hide that the old token is already revoked when the invite fails.',
  ),
  revoke(
    'invite-unknown',
    'message: unknown\n',
    'message: false\n',
    'Hide that a lost invite answer leaves the new link unknown.',
  ),
  revoke(
    'rate-limited',
    "cause.code === 'rateLimited' ?",
    'false ?',
    'Lose the time a rate-limited invite must wait.',
  ),
  revoke(
    'retry',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text the mutant changes
    'next: `${first} \\`${again}\\`. ${safe}`,',
    'next: cause.next,',
    'Leave out how to retry the invite.',
  ),
  revoke(
    'retry-prompt',
    "const network = base.value === serverUrl ? 'local' : quoted;",
    "const network = flags['network'] === undefined ? 'local' : quoted;",
    'Retry with a local address when the address was typed at the prompt.',
  ),
  revoke(
    'retry-local',
    "const network = base.value === serverUrl ? 'local' : quoted;",
    'const network = quoted;',
    'Retry with the loopback URL, which --network refuses, in place of local.',
  ),
  revoke(
    'retry-quote',
    `base.value.replaceAll("'", "'\\\\''")`,
    'base.value',
    'Leave a quote in the address unescaped in the retry.',
  ),
  revoke(
    'retry-dash',
    "member.id.startsWith('-') ? '-- ' : ''",
    "''",
    'Retry an id that starts with a dash without `--`.',
  ),
  revoke(
    'retry-id',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text the mutant changes
    "''}${member.id}`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text the mutant changes
    "''}${name}`;",
    'Retry by name, which a rename in between would break.',
  ),
  revoke(
    'revoked-null',
    'revoked: null,',
    'revoked: false,',
    'Say the revoke did not happen when its answer was lost.',
  ),
  revoke(
    'owner-joined',
    " && item.state === 'active'",
    '',
    'Count an owner who has not joined as another owner.',
  ),
  revoke(
    'invite-check',
    'const link = invited.ok ? inviteLink(base.value, invited.value) : undefined;',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text the mutant changes
    'const link = invited.ok ? `${base.value}/join#${invited.value.code}` : undefined;',
    'Print whatever the server sent as an invite, a token included.',
  ),
  revoke(
    'invite-token',
    '    isToken(code) ||\n',
    '',
    'Take a token-shaped invite code for an invite.',
    'init',
  ),
  revoke(
    'notice',
    '        notice: [\n          done,\n',
    '        notice: [\n',
    'Print the new link without saying the old token no longer works.',
  ),
  revoke(
    'client-fetch',
    '      timeoutMs: context.timeoutMs ?? 10_000,\n',
    '      timeoutMs: context.timeoutMs ?? 10_000,\n      fetch: globalThis.fetch,\n',
    'Send the revoke requests with fetch, which can follow a proxy (issue #85).',
  ),
];

function settings(id: string, search: string, replacement: string, description: string): Mutant {
  return {
    id: `cli.settings.${id}`,
    gate: 'koala settings retention',
    file: 'packages/cli/src/settings.ts',
    search,
    replacement,
    description,
    test: 'packages/cli/test/settings.test.ts',
  };
}
export const settingsMutants = [
  settings(
    'people',
    '  peopleOnly: true,',
    '  peopleOnly: false,',
    'Change retention in an agent session.',
  ),
  settings(
    'shorter',
    'days(next[kind]) < days(now[kind])',
    'days(next[kind]) > days(now[kind])',
    'Ask before a longer time, and not before a shorter one.',
  ),
  settings(
    'until-deleted',
    "kept.keep === 'days' ? kept.days : Number.POSITIVE_INFINITY",
    "kept.keep === 'days' ? kept.days : 0",
    'Treat "until I delete it" as the shortest time.',
  ),
  settings(
    'needs-yes',
    '      if (!agreed.ok) {',
    '      if (false) {',
    'Take no answer for no, and say nothing changed, instead of asking for `--yes`.',
  ),
  settings(
    'for-good',
    "export const FOR_GOOD = 'Nobody can bring it back, except from a backup.';",
    "export const FOR_GOOD = 'You can change it back later.';",
    'Ask without saying the data cannot come back.',
  ),
  settings(
    'checked-first',
    '      if (!parsed) {',
    "      if (typeof flag !== 'string') {",
    'Send a value that is not one of the choices.',
  ),
  settings(
    'whole-value',
    'const next: RetentionSettings = { ...now, ...chosen };',
    'const next = chosen as RetentionSettings;',
    'Send only the kind that was given, which the room refuses.',
  ),
];
