/** KC-130. Which approvals in a member's status they may decide themselves. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Approval, decidableIn, type Role } from '../src/index.ts';

const approval = (id: string, memberId: string): Approval => ({
  id,
  subject: { actionClass: 'destructive', operation: 'force-push', paths: null },
  callHash: null,
  state: 'pending',
  requestedBy: `human:${memberId}`,
  onBehalfOf: `human:${memberId}`,
  requestedAt: '2027-03-04T09:00:00.000Z',
  expiresAt: '2027-03-05T09:00:00.000Z',
  decidedBy: null,
  decidedAt: null,
  soleHumanSelfApproval: false,
});
const member = (id: string, role: Role) => ({ id, name: id, role });

const decidable = (role: Role, others: string[], askers: string[]) => {
  const me = member('me', role);
  const members = [me, ...others.map((id) => member(id, 'owner'))];
  const approvals = askers.map((asker) => approval(`a_${asker}`, asker));
  return decidableIn({ me, members, approvals }).map(({ id }) => id);
};

test('a member may decide what their status lists, but not their own requests', () => {
  assert.deepEqual(decidable('contributor', ['ana'], ['ana', 'me']), ['a_ana']);
});

test('the only active member decides their own requests too, unless they are a viewer', () => {
  assert.deepEqual(decidable('contributor', [], ['me']), ['a_me']);
  assert.deepEqual(decidable('viewer', [], ['me']), []);
});
