/**
 * KC-127. One pure rule decides a tool call (D-120): the order of the checks, what counts, and which approvals
 * are used up. What each check says on its own is in arbiter.test.ts, caps.test.ts and policy.test.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as core from '../src/index.ts';
import {
  type Approval,
  type ApprovalSubject,
  type DecideRequest,
  type Id,
  type Lease,
  type Role,
  SUGGESTED_SETTINGS,
} from '../src/index.ts';
import { deepFreeze } from './helpers.ts';

type Input = Parameters<typeof core.decideCall>[0];
type StoredApproval = Input['approvals'][number];

const NOW = '2027-03-04T12:00:00.000Z';
const LATER = '2027-03-04T13:00:00.000Z';
const [HASH, OTHER_HASH] = ['a', 'b'].map((digit) => `hmac-sha256:${digit.repeat(64)}`) as [
  string,
  string,
];
const CI = '.github/ci.yml';

const lease: Lease = {
  id: 'l_1',
  globs: ['src/**', '.github/**'],
  state: 'live',
  holder: 'agent:codex:s_1',
  memberId: 'm_ana',
  reservedFor: null,
  fence: 1,
  taskId: null,
  grantedAt: NOW,
  expiresAt: LATER,
};
const HELD = [{ id: 'l_1', expiresAt: LATER }];
const PROOF = [{ leaseId: 'l_1', fence: 1 }];

/** An approval that ana got, and the call that used it, if any. */
function approved(id: Id, subject: ApprovalSubject, used?: [Id, string]): StoredApproval {
  const approval: Approval = {
    id,
    subject,
    callHash: subject.actionClass === 'destructive' ? HASH : null,
    state: used === undefined ? 'approved' : 'used',
    requestedBy: 'agent:codex:s_1',
    onBehalfOf: 'human:m_ana',
    requestedAt: NOW,
    expiresAt: LATER,
    decidedBy: 'human:m_sam',
    decidedAt: NOW,
    soleHumanSelfApproval: false,
  };
  return { approval, usedBy: used?.[0] ?? null, usedCallHash: used?.[1] ?? null };
}
const EDIT: ApprovalSubject = { actionClass: 'protected-path', paths: [CI] };
const DELETION: ApprovalSubject = {
  actionClass: 'destructive',
  operation: 'delete-files',
  paths: [CI],
};

const READ: DecideRequest = {
  callId: 'call_1',
  callHash: HASH,
  toolName: 'Tool',
  action: 'read',
  paths: ['src/a.ts'],
  outsideRepo: false,
  destructive: null,
  leases: [],
};
/** Needs a lease and both approvals. */
const DELETE_CI: Partial<DecideRequest> = {
  action: 'write',
  paths: [CI],
  destructive: 'delete-files',
  leases: PROOF,
};

interface Case {
  call?: Partial<DecideRequest>;
  role?: Role;
  cap?: number | null;
  usage?: Input['usage'];
  approvals?: StoredApproval[];
  policy?: Partial<core.ApprovalPolicy>;
  now?: string;
}

/** Decides a call of ana's session. Every input is frozen, so a change to one throws. */
function decide({ call, role = 'contributor', cap = null, usage, approvals, policy, now }: Case) {
  const input: Input = {
    call: { ...READ, ...call } as DecideRequest,
    member: { id: 'm_ana', role, caps: { toolCallsPerDay: cap, approvalsPerDay: null } },
    claimant: { principal: 'agent:codex:s_1', memberId: 'm_ana' },
    settings: {
      protectedPaths: SUGGESTED_SETTINGS.protectedPaths,
      approvalPolicy: { ...SUGGESTED_SETTINGS.approvalPolicy, ...policy },
    },
    leaseTable: { leases: [lease], lastFence: 1, names: new Map(), now: now ?? NOW },
    approvals: approvals ?? [],
    usage: usage ?? { used: 0, counted: false },
    now: now ?? NOW,
  };
  return core.decideCall(deepFreeze(input));
}

/** The code of a refusal, or the approval that an allowed call names. */
function short({ answer, approvalsToUse, counts }: ReturnType<typeof decide>) {
  return {
    answer: answer.ok ? answer.value.approvalId : answer.code,
    toUse: approvalsToUse.map(({ id }) => id),
    counts,
  };
}

test('a call that is wrong in two ways gets the first answer, and uses no approval', () => {
  const full = { cap: 0 };
  const edit = [approved('p_edit', EDIT)];
  const rows: [string, Case, string, boolean][] = [
    ['role, then cap', { role: 'viewer', call: { action: 'write' }, ...full }, 'roleDenied', true],
    ['cap, then lease', { call: { action: 'write' }, ...full }, 'capReached', false],
    ['cap, then approval', { call: DELETE_CI, ...full }, 'capReached', false],
    [
      'lease, then approval',
      { call: { ...DELETE_CI, leases: [] }, approvals: edit },
      'leaseRequired',
      true,
    ],
    ['protected, then destructive', { call: DELETE_CI }, 'protectedPath', true],
    [
      'only the second approval is missing',
      { call: DELETE_CI, approvals: edit },
      'approvalRequired',
      true,
    ],
  ];
  for (const [name, input, code, counts] of rows) {
    assert.deepEqual(short(decide(input)), { answer: code, toUse: [], counts }, name);
  }
});

test('an allowed write names the leases it relies on, and a refusal says why', () => {
  const call = { action: 'write', leases: PROOF } as const;
  assert.deepEqual(decide({ call }), {
    answer: { ok: true, value: { leases: HELD, approvalId: null } },
    approvalsToUse: [],
    counts: true,
  });
  assert.deepEqual(decide({ call: { ...call, leases: [] } }).answer, {
    ok: false,
    code: 'leaseRequired',
    params: { paths: ['src/a.ts'] },
  });
});

test('a call that counted before does not count again, and the cap never refuses it', () => {
  const again = { cap: 1, usage: { used: 1, counted: true } };
  assert.deepEqual(short(decide(again)), { answer: null, toUse: [], counts: false });
  const write = { ...again, call: { action: 'write' } } as const;
  assert.deepEqual(short(decide(write)), { answer: 'leaseRequired', toUse: [], counts: false });
  const viewer = { ...write, role: 'viewer' } as const;
  assert.deepEqual(short(decide(viewer)), { answer: 'roleDenied', toUse: [], counts: false });
});

test('a call of both kinds uses both approvals once, and names the destructive one', () => {
  const [edit, deletion] = [approved('p_edit', EDIT), approved('p_delete', DELETION)];
  const used: [Id, string] = ['call_1', HASH];
  const [usedEdit, usedDeletion] = [
    approved('p_edit', EDIT, used),
    approved('p_delete', DELETION, used),
  ];
  const first = decide({ call: DELETE_CI, approvals: [deletion, edit] });
  assert.deepEqual(first, {
    answer: { ok: true, value: { leases: HELD, approvalId: 'p_delete' } },
    approvalsToUse: [edit.approval, deletion.approval],
    counts: true,
  });
  const rows: [string, StoredApproval[], Id[]][] = [
    ['again', [usedEdit, usedDeletion], []],
    ['one is new', [usedEdit, deletion], ['p_delete']],
  ];
  for (const [name, approvals, toUse] of rows) {
    const answer = short(decide({ call: DELETE_CI, approvals }));
    assert.deepEqual(answer, { answer: 'p_delete', toUse, counts: true }, name);
  }
  // When the policy asks for only one, the answer names that one.
  const policy = { destructive: { requiredFor: [], approvers: [] } };
  const one = short(decide({ call: DELETE_CI, approvals: [edit, deletion], policy }));
  assert.deepEqual(one, { answer: 'p_edit', toUse: ['p_edit'], counts: true });
});

test('another call with the same id but another hash can not use the approval again', () => {
  const approvals = [approved('p_edit', EDIT, ['call_1', HASH])];
  const call: Partial<DecideRequest> = { action: 'execute', paths: [CI] };
  assert.equal(short(decide({ call, approvals })).answer, 'p_edit');
  const other = decide({ call: { ...call, callHash: OTHER_HASH }, approvals });
  assert.deepEqual(short(other), { answer: 'protectedPath', toUse: [], counts: true });
});

test('what can not be judged is refused and not thrown', () => {
  const rows: [string, Case, string][] = [
    ['time', { now: 'soon' }, 'invalidInput'],
    ['time, for a write', { now: 'soon', call: DELETE_CI }, 'invalidInput'],
    ['count', { usage: { used: Number.NaN, counted: false } }, 'invalidInput'],
    ['cap', { cap: -1 }, 'invalidInput'],
  ];
  for (const [name, input, code] of rows) {
    assert.deepEqual(short(decide(input)), { answer: code, toUse: [], counts: false }, name);
  }
  assert.equal(short(decide({ role: '__proto__' as Role })).answer, 'roleDenied');
});

test('guardsOf: what a call may need an approval for, protected paths first', () => {
  const guards = (over: Partial<DecideRequest>) =>
    core.guardsOf(deepFreeze({ ...READ, ...over }), SUGGESTED_SETTINGS.protectedPaths);
  const paths = ['src/a.ts', CI];
  const isProtected = {
    action: { ...EDIT, callId: 'call_1' },
    subject: EDIT,
  };
  const destroys = (all: string[] | null) => ({
    action: { actionClass: 'destructive', callId: 'call_1', callHash: HASH },
    subject: { ...DELETION, paths: all },
  });
  assert.deepEqual(guards({ paths }), [], 'a read');
  assert.deepEqual(guards({ action: 'write' }), [], 'a path that is not protected');
  assert.deepEqual(guards({ action: 'write', paths }), [isProtected]);
  const deletes = { action: 'execute', destructive: 'delete-files' } as const;
  assert.deepEqual(guards({ ...deletes, paths }), [isProtected, destroys(paths)]);
  assert.deepEqual(guards({ ...deletes, paths: null }), [destroys(null)], 'unknown paths');
});

test('approvalsFor: only a call with the same hash sees that it used one', () => {
  const stored = deepFreeze([
    approved('p_new', EDIT),
    approved('p_used', EDIT, ['call_1', HASH]),
    // Used by a lease break, so by no call.
    { ...approved('p_break', { actionClass: 'lease-break', leaseId: 'l_1' }), usedBy: 'l_1' },
  ]);
  const seen = (hash: string) =>
    core.approvalsFor(stored, hash).map(({ approval, usedBy }) => [approval.id, usedBy]);
  assert.deepEqual(seen(HASH), [
    ['p_new', null],
    ['p_used', 'call_1'],
    ['p_break', null],
  ]);
  assert.deepEqual(seen(OTHER_HASH), [
    ['p_new', null],
    ['p_used', null],
    ['p_break', null],
  ]);
});
