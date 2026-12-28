/** KC-114. The whole goal: two people and their agents share one repository, through the API alone. */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

import {
  type AgentClient,
  type DecideRequest,
  type Id,
  type Lease,
  verifyChain,
} from '@koalacode/core';

import {
  allowed,
  ask,
  breakLease,
  claim,
  decide,
  denied,
  leasesOf,
  noApproval,
  settle,
} from './decide-helpers.ts';
import { at } from './helpers.ts';
import {
  badToken,
  call,
  createRoom,
  HOUR,
  invited,
  join_,
  newServer,
  ok,
  type Person,
  type Room,
  refused,
  revoke,
} from './http-helpers.ts';

const from = (client: AgentClient, session: Id) => ({
  ...{ 'Koala-Client': client, 'Koala-Session': session },
  'Koala-Subagent': undefined as Id | undefined,
});
/** What a call relied on. */
const relies = ({ id, expiresAt }: Lease) => [{ id, expiresAt }];

test('two people and their agents work in one repository without overwriting each other', async (t) => {
  const running = await newServer(t);
  const setupCode = running.server.setupCode ?? assert.fail('no setup code');
  const made = ok(await createRoom(running));
  const sam: Person = { id: made.member.id, token: made.token };
  const room: Room = Object.assign(running, { owner: sam });
  const [forAna, forKim] = [await invited(room, 'ana'), await invited(room, 'kim', 'viewer')];
  const ana: Person = { id: forAna.id, token: ok(await join_(room, forAna.code)).token };
  const kim: Person = { id: forKim.id, token: ok(await join_(room, forKim.code)).token };

  // Each starts an agent. Each member gets their own key for the hashes.
  const begin = async ({ token }: Person, client: AgentClient, sessionId: Id) => {
    const body = { sessionId, client, model: 'unknown', worktree: null, branch: null };
    const headers = { 'Koala-Client': client };
    const started = ok(await call(room, 'POST /v1/sessions', { token, headers, body }));
    assert.equal(started.principal, `agent:${client}:${sessionId}`);
    assert.equal(started.resumed, false);
    return { headers: from(client, sessionId), salt: started.hashSalt };
  };
  const claude = await begin(ana, 'claude-code', 's_claude');
  const codex = await begin(sam, 'codex', 's_codex');
  const viewer = await begin(kim, 'codex', 's_viewer');
  assert.equal(new Set([claude.salt, codex.salt, viewer.salt]).size, 3);
  assert.ok(claude.salt.length >= 32);

  type Agent = typeof claude;
  let calls = 0;
  const callId = () => {
    calls += 1;
    return `call_${calls}`;
  };
  const hashed = ({ salt }: Agent, text: string) =>
    `hmac-sha256:${createHmac('sha256', salt).update(text).digest('hex')}`;
  const write = (who: Person, agent: Agent, path: string, ...held: Lease[]) => {
    const leases = held.map(({ id: leaseId, fence }) => ({ leaseId, fence }));
    const id = callId();
    const call = { callId: id, callHash: hashed(agent, id), toolName: 'Edit' };
    return decide(room, who, { ...call, action: 'write', paths: [path], leases }, agent.headers);
  };

  // Both claim, and one of them gets a conflict.
  const api = ok(await claim(room, ana, claude.headers, ['src/api/**']));
  const web = ok(await claim(room, sam, codex.headers, ['src/web/**']));
  refused(await claim(room, sam, codex.headers, ['src/api/a.ts']), {
    code: 'leaseConflict',
    params: {
      ...{ globs: ['src/api/**'], holderName: 'ana', holderClient: 'claude-code' },
      expiresAt: api.expiresAt,
    },
  });
  allowed(await write(ana, claude, 'src/api/a.ts', api), null, relies(api));
  allowed(await write(sam, codex, 'src/web/a.ts', web), null, relies(web));

  // A sub-agent works with the leases and the role of the person who started it.
  const inside = async (who: Person, agent: Agent, subagentId: Id): Promise<Agent> => {
    const id = agent.headers['Koala-Session'];
    const body = { subagentId, parentSubagentId: null };
    const { token } = who;
    const { headers } = agent;
    ok(await call(room, 'POST /v1/sessions/{id}/subagents', { token, id, headers, body }));
    return { ...agent, headers: { ...headers, 'Koala-Subagent': subagentId } };
  };
  const helper = await inside(ana, claude, 'a_ana');
  allowed(await write(ana, helper, 'src/api/b.ts', api), null, relies(api));

  // Writes that must not happen.
  denied(await write(ana, claude, 'docs/a.md'), {
    code: 'leaseRequired',
    params: { paths: ['docs/a.md'] },
  });
  denied(await write(ana, claude, 'src/web/a.ts', api), {
    code: 'leaseConflict',
    params: {
      ...{ globs: ['src/web/**'], holderName: 'sam', holderClient: 'codex' },
      expiresAt: web.expiresAt,
    },
  });
  for (const agent of [viewer, await inside(kim, viewer, 'a_kim')]) {
    denied(await write(kim, agent, 'docs/a.md'), {
      code: 'roleDenied',
      params: { reason: 'role', role: 'viewer', needs: ['owner', 'operator', 'contributor'] },
    });
  }

  // A deletion needs the other person, and happens once.
  const removal = (id: Id): Partial<DecideRequest> => ({
    ...{ callId: id, callHash: hashed(claude, 'rm -r build'), toolName: 'Bash' },
    ...{ action: 'execute', paths: ['build'], destructive: 'recursive-delete' },
  });
  const remove = (id: Id) => decide(room, ana, removal(id), claude.headers);
  const [first, second, third] = [callId(), callId(), callId()];
  denied(await remove(first), noApproval('none', first));
  const asked = ok(await ask(room, ana, { callId: first }, claude.headers));
  assert.deepEqual([asked.state, asked.onBehalfOf], ['pending', `human:${ana.id}`]);
  const seen = ok(await call(room, 'GET /v1/status', { token: sam.token }));
  assert.deepEqual(seen.approvals, [asked]);
  refused(await settle(room, ana, asked.id), {
    code: 'roleDenied',
    params: { reason: 'own-request' },
  });
  assert.equal(ok(await settle(room, sam, asked.id)).state, 'approved');
  allowed(await remove(second), asked.id);
  denied(await remove(third), noApproval('used', third));

  // The owner breaks a lease, and its old fence is worth nothing.
  ok(await breakLease(room, sam, api.id));
  denied(await write(ana, claude, 'src/api/a.ts', api), {
    code: 'staleFence',
    params: { leaseId: api.id, presented: api.fence },
  });
  const again = ok(await claim(room, ana, claude.headers, ['src/api/**']));
  assert.ok(again.fence > web.fence);
  allowed(await write(ana, claude, 'src/api/a.ts', again), null, relies(again));

  // Ana goes on in her other client.
  const { leases } = ok(
    await call(room, 'POST /v1/sessions/{id}/end', {
      ...{ token: ana.token, id: 's_claude', headers: claude.headers },
      body: { leases: 'pending' },
    }),
  );
  const kept: Lease = { ...again, state: 'pending', reservedFor: ana.id, expiresAt: at(HOUR / 2) };
  assert.deepEqual(leases, [kept]);
  const other = await begin(ana, 'codex', 's_other');
  const taken = ok(await claim(room, ana, other.headers, ['src/api/**']));
  assert.deepEqual(
    [taken.id, taken.state, taken.holder, taken.reservedFor],
    [again.id, 'live', 'agent:codex:s_other', null],
  );
  assert.ok(taken.fence > again.fence);
  allowed(await write(ana, other, 'src/api/a.ts', taken), null, relies(taken));

  // Ana leaves, and nothing of hers works.
  const decided = calls;
  assert.deepEqual(ok(await revoke(room, ana.id)), { tokensRevoked: 1 });
  const revoked = badToken('revoked');
  refused(await write(ana, other, 'src/api/a.ts', taken), revoked);
  refused(await claim(room, ana, other.headers, ['docs/**']), revoked);
  refused(await call(room, 'GET /v1/status', { token: ana.token }), revoked);
  const body = { sessionId: 's_other', client: 'codex', model: 'unknown' } as const;
  const resume = { ...body, worktree: null, branch: null };
  refused(await call(room, 'POST /v1/sessions', { token: ana.token, body: resume }), revoked);
  assert.deepEqual(await leasesOf(room, sam), [web]);
  ok(await claim(room, sam, codex.headers, ['src/api/**']));

  // The owner's log is whole, and holds nothing secret.
  const { items: log, more } = ok(await call(room, 'GET /v1/events', { token: sam.token }));
  assert.equal(more, false);
  assert.equal(verifyChain(log, null).ok, true);
  const expected = {
    ...{ 'session.started': 4, 'session.ended': 2, 'tool.decided': decided },
    ...{ 'lease.broken': 1, 'lease.pending': 1, 'lease.taken-over': 1 },
    ...{ 'approval.requested': 1, 'approval.used': 1, 'member.revoked': 1 },
  };
  for (const [kind, count] of Object.entries(expected)) {
    assert.equal(log.filter((event) => event.kind === kind).length, count, kind);
  }
  const secrets = [setupCode, forAna.code, forKim.code, claude.salt];
  secrets.push(sam.token, ana.token, kim.token);
  const text = JSON.stringify([log, room.log]);
  assert.ok(text.includes(ana.id));
  for (const secret of secrets) {
    assert.equal(text.includes(secret.replace(/^(?:kc|inv|setup)_/, '')), false);
  }
  // Only the answers to ana's starts hold their key.
  const holding = room.answers.filter(({ text }) => text.includes(claude.salt));
  assert.equal(holding.length, 2);
});
