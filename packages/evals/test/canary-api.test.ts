/**
 * KC-251. Canary probes on every read endpoint of the API, the brief and its deltas included, as each
 * role, as a person and as an agent, and as members whose access is over (brief §11, KM-02).
 *
 * Purity: I/O. A loopback room in a temporary folder.
 * Reads: only the room's answers.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Endpoint } from '@koalacode/core';

import { call } from '../../server/test/http-helpers.ts';
import { AGENT, canaryRoom, GONE, type Member, Probe, READERS } from './canary-room.ts';

/** Every read, with its query. `{id}` is filled in by the caller. */
const READS: [Endpoint, string][] = [
  ['GET /v1/status', ''],
  ['GET /v1/brief', ''],
  ['GET /v1/goal', ''],
  ['GET /v1/decisions', ''],
  ['GET /v1/tasks', ''],
  ['GET /v1/handoffs', ''],
  ['GET /v1/handoffs', '?to=me'],
  ['GET /v1/handoffs', '?state=open'],
  ['GET /v1/nudges', ''],
  ['GET /v1/nudges', '?unread=true'],
  ['GET /v1/events', ''],
  ['GET /v1/events', '?order=newest'],
  ['GET /v1/leases', ''],
  ['GET /v1/approvals', ''],
  ['GET /v1/members', ''],
  ['GET /v1/settings', ''],
];

const headersFor = (member: Member, agent: boolean) =>
  agent ? AGENT(member.session) : { 'Koala-Client': 'cli' };

test('no canary reaches an API reader who must not see it, and each reaches those who may', async (t) => {
  const { room, people, plant } = await canaryRoom(t);
  const before = new Map<string, string>();
  for (const name of READERS) {
    for (const agent of [false, true]) {
      const answer = await call(room, 'GET /v1/brief', {
        token: people[name].token,
        headers: headersFor(people[name], agent),
      });
      assert.equal(answer.status, 200, answer.text);
      before.set(`${name} ${agent}`, (answer.body as { cursor: string }).cursor);
    }
  }
  const { canaries, shared } = await plant();
  const probe = new Probe(canaries);
  const taskId = (() => {
    const found = room.store().read((tx) => tx.memory.tasks())[0];
    return found?.id ?? assert.fail('no task');
  })();

  for (const name of READERS) {
    const member = people[name];
    for (const agent of [false, true]) {
      const by = agent ? '-agent' : '';
      const read = async (endpoint: Endpoint, query = '', id?: string) => {
        const answer = await call(room, endpoint, {
          token: member.token,
          headers: headersFor(member, agent),
          query,
          ...(id === undefined ? {} : { id }),
        });
        const kind =
          endpoint !== 'GET /v1/brief' ? 'api' : query.startsWith('?since') ? 'delta' : 'brief';
        probe.read(kind + by, name, `${endpoint}${query}`, answer.text);
        return answer;
      };
      for (const [endpoint, query] of READS) await read(endpoint, query);
      await read('GET /v1/tasks/{id}', '', taskId);
      // Every page of the log, both ways.
      for (const order of ['oldest', 'newest']) {
        let after: string | null = null;
        for (let pages = 0; pages < 20; pages += 1) {
          const query = `?order=${order}&limit=5${after === null ? '' : `&after=${after}`}`;
          const answer = await read('GET /v1/events', query);
          const body = answer.body as { items: { event_id: string }[]; more: boolean };
          if (!body.more) break;
          after = body.items.at(-1)?.event_id ?? null;
        }
      }
      // The delta since a brief read before anything was planted.
      const since = before.get(`${name} ${agent}`) ?? assert.fail('no cursor');
      const delta = await read('GET /v1/brief', `?since=${since}`);
      assert.equal((delta.body as { kind: string }).kind, 'delta', delta.text);
    }
  }

  // Each canary reaches everyone who may see it, as a person and as an agent. The worktree and
  // branch of a session are not shown on any read, so they are only checked as never leaking.
  const api = probe.keys(
    ({ key }) =>
      !key.includes('secret') &&
      !key.startsWith('token') &&
      !key.startsWith('session.worktree') &&
      !key.startsWith('session.branch'),
  );
  const brief = [
    ...shared.filter((key) => key !== 'shared-nudge.id'),
    ...probe.keys(({ key }) =>
      /^handoff\.(done|remaining|questions|branch|worktree|commit|id)$/.test(key),
    ),
  ];
  for (const by of ['', '-agent']) {
    probe.sees(`api${by}`, api);
    probe.sees(`brief${by}`, brief);
    probe.sees(`delta${by}`, brief);
    // The brief shows a nudge to the one it is for.
    probe.sees(
      `brief${by}`,
      ['private-nudge.text', 'shared-nudge.text', 'private-nudge.id'],
      ['ben'],
    );
  }
  assert.ok(shared.length >= 7, 'shared canaries');
});

test('a hidden id gives the same answer as one that does not exist', async (t) => {
  const { room, people, plant } = await canaryRoom(t);
  const { hidden } = await plant();
  const cases: [string, string, Endpoint, (id: string) => string][] = [
    ['dan', hidden.event, 'GET /v1/events', (id) => `?after=${id}`],
    ['kim', hidden.event, 'GET /v1/events', (id) => `?after=${id}`],
    ['ben', hidden.event, 'GET /v1/events', (id) => `?after=${id}`],
    ['dan', hidden.handoff, 'GET /v1/handoffs', (id) => `?cursor=${id}`],
    ['kim', hidden.handoff, 'GET /v1/handoffs', (id) => `?cursor=${id}`],
    ['dan', hidden.nudge, 'GET /v1/nudges', (id) => `?cursor=${id}`],
    ['sam', hidden.nudge, 'GET /v1/nudges', (id) => `?cursor=${id}`],
    ['dan', hidden.event, 'GET /v1/brief', (id) => `?since=${id}`],
    ['kim', hidden.event, 'GET /v1/brief', (id) => `?since=${id}`],
  ];
  for (const [name, id, endpoint, query] of cases) {
    const member = people[name as 'dan'];
    for (const headers of [{ 'Koala-Client': 'cli' }, AGENT(member.session)]) {
      const ask = (each: string) =>
        call(room, endpoint, { token: member.token, headers, query: query(each) });
      const unknown = await ask('x_none');
      const secret = await ask(id);
      assert.deepEqual(
        [secret.status, secret.text],
        [unknown.status, unknown.text],
        `${endpoint} for ${name}`,
      );
    }
  }
});

test('a revoked or forgotten member reads nothing, as a person or an agent', async (t) => {
  const { room, gone, plant } = await canaryRoom(t);
  const { canaries } = await plant();
  const probe = new Probe(canaries);
  for (const name of GONE) {
    const member = gone[name];
    for (const headers of [{ 'Koala-Client': 'cli' }, AGENT(member.session)]) {
      for (const [endpoint, query] of READS) {
        const answer = await call(room, endpoint, { token: member.token, headers, query });
        assert.equal(answer.status, 401, `${endpoint} for ${name}: ${answer.text}`);
        probe.read('api', name, endpoint, answer.text);
      }
    }
  }
});
