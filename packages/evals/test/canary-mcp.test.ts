/**
 * KC-251. Canary probes on every read tool of the MCP server, as each role and as members whose
 * access is over. The server runs in the test over its stdio streams, against a loopback room.
 *
 * Purity: I/O. A loopback room in a temporary folder.
 * Reads: only the tools' answers.
 */
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';

import { runServer } from '@koalacode/mcp';

import { canaryRoom, GONE, type Member, Probe, READERS } from './canary-room.ts';

/** Every read tool, with the arguments that show the most. */
const READS: [string, Record<string, unknown>][] = [
  ['room_brief', {}],
  ['room_status', {}],
  ['approval_status', {}],
  ['read_handoffs', { limit: 100 }],
  ['read_handoffs', { toMe: true, limit: 100 }],
  ['read_handoffs', { state: 'open', limit: 100 }],
  ['list_events', { limit: 100 }],
  ['list_tasks', { limit: 100 }],
  ['list_decisions', { limit: 100 }],
];

interface Answer {
  id?: unknown;
  result?: { isError?: boolean; content?: { text: string }[] };
  error?: { code: number };
}

/** An MCP server for `member`'s agent, in `member`'s session, on the room. */
function serve(url: string, member: Member) {
  const input = new PassThrough();
  const output = new PassThrough();
  const waiting = new Map<unknown, (answer: Answer) => void>();
  let written = '';
  let buffer = '';
  output.setEncoding('utf8');
  output.on('data', (chunk: string) => {
    written += chunk;
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const answer = JSON.parse(line) as Answer;
      waiting.get(answer.id)?.(answer);
    }
  });
  const done = runServer({
    connect: () => Promise.resolve({ ok: true, value: { serverUrl: url, token: member.token } }),
    env: { CLAUDE_CODE_SESSION_ID: member.session },
    input,
    output,
  });
  let id = 0;
  const tool = async (name: string, args: Record<string, unknown>) => {
    id += 1;
    const answer = new Promise<Answer>((resolve) => waiting.set(id, resolve));
    const params = { name, arguments: args };
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params })}\n`);
    const { result } = await answer;
    return { isError: result?.isError === true, text: String(result?.content?.[0]?.text) };
  };
  const close = async () => {
    input.end();
    await done;
    return written;
  };
  return { tool, close };
}

test('no canary reaches an MCP reader who must not see it, and each reaches those who may', async (t) => {
  const { room, people, gone, plant } = await canaryRoom(t);
  const { canaries, shared } = await plant();
  const probe = new Probe(canaries);

  for (const name of READERS) {
    const server = serve(room.server.url, people[name]);
    for (const [tool, args] of READS) {
      const answer = await server.tool(tool, args);
      assert.equal(answer.isError, false, `${tool} for ${name}: ${answer.text}`);
      probe.read('mcp', name, `${tool} ${JSON.stringify(args)}`, answer.text);
    }
    // Everything the server wrote, its errors and notices included.
    probe.read('mcp', name, 'stdout', await server.close());
  }

  // Shared items and the private handoff reach everyone who may see them; the nudge reaches ben.
  const handoff = probe.keys(({ key }) =>
    /^handoff\.(done|remaining|questions|branch|worktree|commit|id)$/.test(key),
  );
  probe.sees('mcp', [...shared.filter((key) => key !== 'shared-nudge.id'), ...handoff]);
  probe.sees('mcp', ['private-nudge.text', 'shared-nudge.text'], ['ben']);
  // The events of ana's private session reach her, owners and operators.
  probe.sees('mcp', ['session.tool', 'session.event0']);

  for (const name of GONE) {
    const server = serve(room.server.url, gone[name]);
    for (const [tool, args] of READS) {
      const answer = await server.tool(tool, args);
      assert.equal(answer.isError, true, `${tool} for ${name}: ${answer.text}`);
      probe.read('mcp', name, tool, answer.text);
    }
    probe.read('mcp', name, 'stdout', await server.close());
  }
});
