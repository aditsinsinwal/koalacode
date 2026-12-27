/**
 * KC-102. Which role may call which endpoint, and which tool actions.
 *
 * The expected answers come from the "Who:" lines in `docs/api-v1.md`, not from `ENDPOINTS`, so a
 * wrong table cannot agree with itself.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  checkEndpoint,
  checkToolAction,
  ENDPOINTS,
  type Endpoint,
  type Principal,
  type Role,
  type ToolAction,
} from '../src/index.ts';

const EVERY_ROLE: Role[] = ['owner', 'operator', 'contributor', 'viewer'];
const EDITORS: Role[] = ['owner', 'operator', 'contributor'];
const UNKNOWN_ROLES = ['admin', '', 'Owner', 'constructor', '__proto__'] as unknown as Role[];
const PERSON: Principal = 'human:m_sam';
const NOT_PEOPLE: Principal[] = ['agent:claude-code:s_1', 'subagent:codex:sa_1', 'system'];

const allowed = { ok: true, value: null };
const personOnly = { ok: false, code: 'roleDenied', params: { reason: 'person-only' } };
const wrongRole = (role: Role, needs: Role[]) => ({
  ok: false,
  code: 'roleDenied',
  params: { reason: 'role', role, needs },
});

interface Who {
  /** `null`: called without a member token. */
  roles: Role[] | null;
  peopleOnly: boolean;
}

function readWho(line: string): Who {
  if (line === 'no member token') return { roles: null, peopleOnly: false };
  const [list = '', ...rest] = line.split('; ');
  assert.ok(rest.length === 0 || rest.join() === 'people only', `cannot read "${line}"`);
  const roles = list === 'every role' ? EVERY_ROLE : (list.split(', ') as Role[]);
  for (const role of roles) assert.ok(EVERY_ROLE.includes(role), `cannot read "${line}"`);
  return { roles, peopleOnly: rest.length > 0 };
}

const doc = readFileSync(new URL('../../../docs/api-v1.md', import.meta.url), 'utf8');
const WHO = [...doc.matchAll(/^### `([A-Z]+ [^`]+)`\n\n\*\*Who:\*\* (.+)\.$/gm)].map(
  ([, endpoint, line]) => [endpoint as Endpoint, readWho(line ?? '')] as const,
);

test('the page says who may call every endpoint', () => {
  assert.deepEqual(WHO.map(([endpoint]) => endpoint).sort(), Object.keys(ENDPOINTS).sort());
});

function expected({ roles, peopleOnly }: Who, role: Role, principal: Principal) {
  if (roles === null) return allowed;
  if (peopleOnly && principal !== PERSON) return personOnly;
  return roles.includes(role) ? allowed : wrongRole(role, roles);
}

for (const [endpoint, who] of WHO) {
  test(`${endpoint}: only the documented roles and principals get in`, () => {
    for (const role of [...EVERY_ROLE, ...UNKNOWN_ROLES]) {
      for (const principal of [PERSON, ...NOT_PEOPLE]) {
        assert.deepEqual(
          checkEndpoint(endpoint, role, principal),
          expected(who, role, principal),
          `${role || '(empty)'} as ${principal}`,
        );
      }
    }
  });
}

for (const endpoint of [
  'GET /v1/none',
  'get /v1/status',
  'GET /v1/status ',
  '',
  '__proto__',
  'constructor',
  'toString',
  'hasOwnProperty',
  undefined,
  null,
] as unknown as Endpoint[]) {
  test(`an unknown endpoint lets nobody in: ${JSON.stringify(endpoint)}`, () => {
    for (const role of [...EVERY_ROLE, ...UNKNOWN_ROLES]) {
      for (const principal of [PERSON, ...NOT_PEOPLE]) {
        assert.deepEqual(
          checkEndpoint(endpoint, role, principal),
          wrongRole(role, []),
          `${role || '(empty)'} as ${principal}`,
        );
      }
    }
  });
}

test('a viewer may only read, and the other roles may do all three', () => {
  for (const action of ['read', 'write', 'execute'] satisfies ToolAction[]) {
    for (const role of EDITORS) assert.deepEqual(checkToolAction(role, action), allowed);
    assert.deepEqual(
      checkToolAction('viewer', action),
      action === 'read' ? allowed : wrongRole('viewer', EDITORS),
    );
    for (const role of UNKNOWN_ROLES) {
      assert.deepEqual(checkToolAction(role, action), wrongRole(role, EDITORS));
    }
  }
});

test('changing the returned list of roles changes no later answer', () => {
  for (const check of [
    () => checkEndpoint('POST /v1/leases', 'viewer', PERSON),
    () => checkEndpoint('GET /v1/export', 'viewer', PERSON),
    () => checkToolAction('viewer', 'write'),
  ]) {
    const first = check();
    const before = structuredClone(first);
    assert.ok(!first.ok && first.params.reason === 'role');
    first.params.needs.push('viewer');
    first.params.needs.shift();
    assert.deepEqual(check(), before);
  }
});
