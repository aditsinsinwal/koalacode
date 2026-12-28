/**
 * KC-233. Issue #131. `koala approve` and `koala deny`: a person reads the request at a terminal
 * and says yes there (api-v1, `POST /v1/approvals/{id}/decision`).
 *
 * Purity: I/O through the saved connection, the room client and the terminal.
 * Reads: the arguments, the detected session, answers typed at a terminal and room replies.
 *
 * There is no flag that answers for the person, `--yes` or any other: an agent could pass it too.
 * Without a terminal the command refuses. With `--json` the request and the question go to the
 * terminal, and only the result to stdout.
 */
import { randomUUID } from 'node:crypto';
import type { Command, Context, Outcome } from './cli.ts';
import { createClient } from './client/index.ts';
import { loadConnection } from './config/index.ts';
import { EXIT, localError, roomError, usageError } from './errors.ts';

/**
 * Writes every character that could hide or rewrite text as a `\u{…}` escape, and a backslash as
 * two, so the person sees exactly what the room sent: a right-to-left mark or a zero-width space
 * cannot make one path look like another.
 */
export function visible(text: string): string {
  return text.replace(/[\\\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/gu, (character) =>
    character === ' '
      ? ' '
      : character === '\\'
        ? '\\\\'
        : `\\u{${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`,
  );
}

const text = (value: unknown) => visible(typeof value === 'string' ? value : String(value));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The lines that show a request: who asks, what, and which paths. */
export function describeRequest(approval: unknown, names: ReadonlyMap<string, string>): string[] {
  const record = isRecord(approval) ? approval : {};
  const subject = isRecord(record['subject']) ? record['subject'] : {};
  const person = (principal: unknown) => {
    const id = typeof principal === 'string' ? principal.replace(/^human:/, '') : '';
    const name = names.get(id);
    return name === undefined ? text(principal) : `${text(name)} (${text(id)})`;
  };
  const lines = [
    `  request:      ${text(record['id'])}`,
    `  asked for:    ${person(record['onBehalfOf'])}`,
    `  asked by:     ${text(record['requestedBy'])}`,
    `  kind:         ${text(subject['actionClass'])}`,
  ];
  if (subject['operation'] !== undefined)
    lines.push(`  command:      ${text(subject['operation'])}`);
  if (subject['leaseId'] !== undefined) lines.push(`  lease:        ${text(subject['leaseId'])}`);
  if (subject['memberId'] !== undefined)
    lines.push(`  member:       ${person(subject['memberId'])}`);
  if (subject['role'] !== undefined) lines.push(`  new role:     ${text(subject['role'])}`);
  if ('paths' in subject) {
    const paths = subject['paths'];
    if (!Array.isArray(paths)) lines.push('  paths:        unknown');
    else if (paths.length === 0) lines.push('  paths:        none');
    else lines.push('  paths:', ...paths.map((path) => `    ${text(path)}`));
  }
  lines.push(
    `  state:        ${text(record['state'])}`,
    `  expires at:   ${text(record['expiresAt'])}`,
  );
  return lines;
}

const noTerminal = (name: string): Outcome => ({
  ok: false,
  error: {
    code: 'terminalRequired',
    params: {},
    message: `\`koala ${name}\` asks a person at a terminal, and this has none.`,
    next: `Run \`koala ${name}\` yourself, in your own terminal. No flag answers for you, so a script or an agent cannot decide.`,
    exit: EXIT.refused,
  },
});

async function decide(name: 'approve' | 'deny', context: Context): Promise<Outcome> {
  const [id] = context.args;
  if (!id) return { ok: false, error: usageError('Name the approval to decide.', summaryOf(name)) };
  // Checked before the room is asked anything, so a script learns at once that it cannot decide.
  const ask = context.terminal;
  if (!ask) return noTerminal(name);
  const saved = loadConnection(context.cwd, { env: context.env, platform: process.platform });
  if (!saved.ok) return { ok: false, error: localError(saved.code) };
  const { serverUrl, token } = saved.value;
  const client = createClient({
    serverUrl,
    token,
    client: 'cli',
    correlationId: randomUUID(),
    timeoutMs: context.timeoutMs ?? 10_000,
  });

  const approval = await client.call('GET /v1/approvals/{id}', { id });
  if (!approval.ok) return { ok: false, error: roomError(approval.error) };
  const status = await client.call('GET /v1/status');
  const members = status.ok && Array.isArray(status.value.members) ? status.value.members : [];
  const names = new Map(members.map((member) => [String(member.id), String(member.name)]));

  const verb = name === 'approve' ? 'Approve' : 'Deny';
  const shown = [
    `koala ${name} will decide this request as you:`,
    ...describeRequest(approval.value, names),
    'Characters that could hide text are written as \\u{…}.',
    '',
  ].join('\n');
  (context.stderr ?? (() => {}))(shown);
  const reply = await ask(`${verb} ${text(id)}? [y/N] `);
  // No, an empty answer and the end of input all leave the request as it is.
  if (reply === null || !/^\s*y(es)?\s*$/i.test(reply)) {
    return { ok: true, value: { decided: false }, text: 'Nothing was decided.' };
  }

  const decision = name === 'approve' ? 'approved' : 'denied';
  const result = await client.call('POST /v1/approvals/{id}/decision', {
    id,
    body: { decision },
  });
  if (!result.ok) return { ok: false, error: roomError(result.error) };
  const state = isRecord(result.value) ? result.value['state'] : undefined;
  return {
    ok: true,
    value: result.value,
    text: `${text(id)} is ${text(state ?? decision)}.`,
  };
}

const summaryOf = (name: string) =>
  `Run koala ${name} <approval-id> in your own terminal using the id from koala status. It shows the request and asks before it decides. No flag skips the question, and without a terminal it refuses.`;

export function decideCommand(name: 'approve' | 'deny'): Command {
  return {
    name,
    summary: summaryOf(name),
    maxArgs: 1,
    talksToRoom: true,
    secretArgs: true,
    // A person decides as themselves. An agent session is refused (api-v1, "People only").
    peopleOnly: true,
    run: (context) => decide(name, context),
  };
}

export const decideCommands = [decideCommand('approve'), decideCommand('deny')];
