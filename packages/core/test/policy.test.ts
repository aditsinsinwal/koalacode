import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as core from '../src/index.ts';
import {
  ACTION_CLASSES,
  type ActionClass,
  APPROVAL_STATES,
  type Approval,
  type ApprovalPolicy,
  type ApprovalState,
  type ApprovalSubject,
  describeFailure,
  type Failure,
  type HumanPrincipal,
  type Id,
  type Member,
  type Principal,
  ROLES,
  type Role,
  SUGGESTED_SETTINGS,
} from '../src/index.ts';
import type { ApprovalRecord, GuardedAction } from '../src/policy.ts';
import * as policyModule from '../src/policy.ts';

const HASH = `hmac-sha256:${'a1'.repeat(32)}`;
const OTHER_HASH = `hmac-sha256:${'b2'.repeat(32)}`;
const SAM = 'human:m_sam';
const ANA = 'human:m_ana';

const REQUESTED = '2027-03-04T12:00:00.000Z';
const NOW = '2027-03-04T18:00:00.000Z';
const EXPIRES = '2027-03-05T12:00:00.000Z';
const BEFORE = '2027-03-05T11:59:59.999Z';
const AFTER = '2027-03-05T12:00:00.001Z';

/** Freezes everything inside, so that a function that changes its input throws. */
function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) freeze(inner);
  }
  return value;
}

// Every call in this file goes through these, so every input is frozen.
const checkApproval = (...args: Parameters<typeof policyModule.checkApproval>) =>
  policyModule.checkApproval(...freeze(args));
const requestApproval = (...args: Parameters<typeof policyModule.requestApproval>) =>
  policyModule.requestApproval(...freeze(args));
const checkDecider = (...args: Parameters<typeof policyModule.checkDecider>) =>
  policyModule.checkDecider(...freeze(args));
const expireApprovals = (...args: Parameters<typeof policyModule.expireApprovals>) =>
  policyModule.expireApprovals(...freeze(args));

const SUGGESTED = SUGGESTED_SETTINGS.approvalPolicy;
const CHANGED: ApprovalPolicy = {
  destructive: { requiredFor: ['viewer'], approvers: ['owner'] },
  'protected-path': { requiredFor: ['owner'], approvers: ['contributor'] },
  'lease-break': { requiredFor: ['operator', 'contributor'], approvers: [] },
  'role-change': { requiredFor: [...ROLES], approvers: ['operator', 'viewer'] },
};

/** The same rule for every class. */
function everyClass(requiredFor: Role[], approvers: Role[]): ApprovalPolicy {
  const rule = () => ({ requiredFor: [...requiredFor], approvers: [...approvers] });
  return {
    destructive: rule(),
    'protected-path': rule(),
    'lease-break': rule(),
    'role-change': rule(),
  };
}
const STRICT = everyClass([...ROLES], ['owner', 'operator']);

const PATHS = ['.github/workflows/ci.yml', 'package-lock.json'];
const ACTIONS: Record<ActionClass, GuardedAction> = {
  destructive: { actionClass: 'destructive', callId: 'call_1', callHash: HASH },
  'protected-path': { actionClass: 'protected-path', callId: 'call_1', paths: PATHS },
  'lease-break': { actionClass: 'lease-break', leaseId: 'l_1' },
  'role-change': { actionClass: 'role-change', memberId: 'm_kim', role: 'operator' },
};
const SUBJECTS: Record<ActionClass, ApprovalSubject> = {
  destructive: { actionClass: 'destructive', operation: 'delete-files', paths: ['build'] },
  'protected-path': { actionClass: 'protected-path', paths: PATHS },
  'lease-break': { actionClass: 'lease-break', leaseId: 'l_1' },
  'role-change': { actionClass: 'role-change', memberId: 'm_kim', role: 'operator' },
};
const REQUESTER = { person: SAM, role: 'contributor' } as const;

/** An approval that covers `ACTIONS[actionClass]` for Sam, unless `changes` says otherwise. */
function approvalFor(actionClass: ActionClass, changes: Partial<Approval> = {}): Approval {
  const state = changes.state ?? 'pending';
  const decided = state === 'approved' || state === 'denied' || state === 'used';
  return {
    id: 'a_1',
    subject: structuredClone(SUBJECTS[actionClass]),
    callHash: actionClass === 'destructive' ? HASH : null,
    state,
    requestedBy: 'agent:claude-code:s_1',
    onBehalfOf: SAM,
    requestedAt: REQUESTED,
    expiresAt: EXPIRES,
    decidedBy: decided ? ANA : null,
    decidedAt: decided ? '2027-03-04T12:05:00.000Z' : null,
    soleHumanSelfApproval: false,
    ...changes,
  };
}
const record = (approval: Approval, usedBy: Id | null = null): ApprovalRecord => ({
  approval,
  usedBy,
});

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length === 0) return [[]];
  return items.flatMap((item, at) =>
    permutations(items.toSpliced(at, 1)).map((rest) => [item, ...rest]),
  );
}

/** Asserts the exact failure, and that a person gets a sentence and a next step. */
function assertFails(result: unknown, failure: Failure, label?: string): void {
  assert.deepEqual(result, { ok: false, ...failure }, label);
  const { message, next } = describeFailure(failure);
  assert.ok(message.trim().length > 0, label);
  assert.ok(next.trim().length > 0, label);
}
function assertOk(result: unknown, value: unknown, label?: string): void {
  assert.deepEqual(result, { ok: true, value }, label);
}

type Previous = 'none' | 'denied' | 'expired' | 'used';
/** The refusal when no approval counts. */
function refusal(action: GuardedAction, approvers: Role[], previous: Previous): Failure {
  if (action.actionClass === 'protected-path') {
    const { paths, callId } = action;
    return { code: 'protectedPath', params: { paths: [...paths], approvers, callId } };
  }
  const callId = action.actionClass === 'destructive' ? action.callId : null;
  const { actionClass } = action;
  return { code: 'approvalRequired', params: { actionClass, approvers, previous, callId } };
}
function pending(approval: Approval, approvers: Role[]): Failure {
  const { id: approvalId, expiresAt } = approval;
  const { actionClass } = approval.subject;
  return { code: 'approvalPending', params: { approvalId, actionClass, approvers, expiresAt } };
}
const roleDenied = (role: Role, needs: Role[]): Failure => ({
  code: 'roleDenied',
  params: { reason: 'role', role, needs },
});
const OWN_REQUEST: Failure = { code: 'roleDenied', params: { reason: 'own-request' } };
const PERSON_ONLY: Failure = { code: 'roleDenied', params: { reason: 'person-only' } };
const BAD_NOW: Failure = {
  code: 'invalidInput',
  params: { field: 'now', problem: 'bad-format' },
};
const NOT_NEEDED = { approvalId: null, firstUse: false };

test('index.ts exports the four functions', () => {
  assert.equal(core.checkApproval, policyModule.checkApproval);
  assert.equal(core.requestApproval, policyModule.requestApproval);
  assert.equal(core.checkDecider, policyModule.checkDecider);
  assert.equal(core.expireApprovals, policyModule.expireApprovals);
});

// --- checkApproval

const NEEDS: [string, ApprovalPolicy, Record<ActionClass, Role[]>][] = [
  [
    'suggested',
    SUGGESTED,
    {
      destructive: ['owner', 'operator', 'contributor'],
      'protected-path': ['operator', 'contributor'],
      'lease-break': [],
      'role-change': [],
    },
  ],
  [
    'changed',
    CHANGED,
    {
      destructive: ['viewer'],
      'protected-path': ['owner'],
      'lease-break': ['operator', 'contributor'],
      'role-change': ['owner', 'operator', 'contributor', 'viewer'],
    },
  ],
];

test('the policy decides which roles need an approval, for every class', () => {
  for (const [name, policy, needs] of NEEDS) {
    for (const actionClass of ACTION_CLASSES) {
      for (const role of ROLES) {
        const label = `${name}, ${actionClass}, ${role}`;
        const action = ACTIONS[actionClass];
        const requester = { person: SAM, role } as const;
        const approved = [record(approvalFor(actionClass, { state: 'approved' }))];
        const without = checkApproval(policy, action, requester, [], NOW);
        const withApproval = checkApproval(policy, action, requester, approved, NOW);
        if (needs[actionClass].includes(role)) {
          assertFails(without, refusal(action, policy[actionClass].approvers, 'none'), label);
          assertOk(withApproval, { approvalId: 'a_1', firstUse: true }, label);
        } else {
          assertOk(without, NOT_NEEDED, label);
          assertOk(withApproval, NOT_NEEDED, `${label}: the approval is not used up`);
        }
      }
    }
  }
});

test('a protected-path action without paths needs no approval', () => {
  const action = { actionClass: 'protected-path', callId: 'call_1', paths: [] } as const;
  for (const state of APPROVAL_STATES) {
    const records = [record(approvalFor('protected-path', { state }))];
    assertOk(checkApproval(STRICT, action, REQUESTER, records, NOW), NOT_NEEDED, state);
  }
});

test('refusals carry exactly the documented parameters', () => {
  const ask = (actionClass: ActionClass, records: ApprovalRecord[] = []) =>
    checkApproval(STRICT, ACTIONS[actionClass], REQUESTER, records, NOW);
  const approvers: Role[] = ['owner', 'operator'];
  assertFails(ask('protected-path'), {
    code: 'protectedPath',
    params: {
      paths: ['.github/workflows/ci.yml', 'package-lock.json'],
      approvers,
      callId: 'call_1',
    },
  });
  assertFails(ask('destructive'), {
    code: 'approvalRequired',
    params: { actionClass: 'destructive', approvers, previous: 'none', callId: 'call_1' },
  });
  for (const actionClass of ['lease-break', 'role-change'] as const) {
    assertFails(ask(actionClass), {
      code: 'approvalRequired',
      params: { actionClass, approvers, previous: 'none', callId: null },
    });
  }
  assertFails(ask('role-change', [record(approvalFor('role-change'))]), {
    code: 'approvalPending',
    params: { approvalId: 'a_1', actionClass: 'role-change', approvers, expiresAt: EXPIRES },
  });
});

test('each state counts only until expiresAt, for every class', () => {
  type Outcome = 'allowed' | 'pending' | Previous;
  const table: [ApprovalState, before: Outcome, from: Outcome][] = [
    ['pending', 'pending', 'expired'],
    ['approved', 'allowed', 'expired'],
    ['denied', 'denied', 'denied'],
    ['expired', 'expired', 'expired'],
    ['used', 'used', 'used'],
  ];
  assert.deepEqual(
    table.map(([state]) => state),
    [...APPROVAL_STATES],
  );
  for (const actionClass of ACTION_CLASSES) {
    const action = ACTIONS[actionClass];
    for (const [state, before, from] of table) {
      const approval = approvalFor(actionClass, { state });
      const toolCall = actionClass === 'destructive' || actionClass === 'protected-path';
      const usedBy = state === 'used' && toolCall ? 'call_other' : null;
      for (const [now, outcome] of [
        [BEFORE, before],
        [EXPIRES, from],
        [AFTER, from],
      ] as const) {
        const label = `${actionClass}, ${state}, ${now}`;
        const result = checkApproval(STRICT, action, REQUESTER, [record(approval, usedBy)], now);
        if (outcome === 'allowed') assertOk(result, { approvalId: 'a_1', firstUse: true }, label);
        else if (outcome === 'pending') {
          assertFails(result, pending(approval, ['owner', 'operator']), label);
        } else assertFails(result, refusal(action, ['owner', 'operator'], outcome), label);
      }
    }
  }
});

test('the call that used an approval may use it again until it expires, and no other call may', () => {
  for (const actionClass of ['destructive', 'protected-path'] as const) {
    const action = ACTIONS[actionClass];
    const first = checkApproval(
      STRICT,
      action,
      REQUESTER,
      [record(approvalFor(actionClass, { state: 'approved' }))],
      NOW,
    );
    assertOk(first, { approvalId: 'a_1', firstUse: true }, actionClass);

    const used = [record(approvalFor(actionClass, { state: 'used' }), 'call_1')];
    const refused = refusal(action, ['owner', 'operator'], 'used');
    for (const now of [NOW, BEFORE]) {
      const again = checkApproval(STRICT, action, REQUESTER, used, now);
      assertOk(again, { approvalId: 'a_1', firstUse: false }, `${actionClass}, ${now}`);
    }
    for (const now of [EXPIRES, AFTER]) {
      const late = checkApproval(STRICT, action, REQUESTER, used, now);
      assertFails(late, refused, `${actionClass}, ${now}`);
    }

    const other = { ...action, callId: 'call_2' } as GuardedAction;
    assertFails(
      checkApproval(STRICT, other, REQUESTER, used, NOW),
      refusal(other, ['owner', 'operator'], 'used'),
      `${actionClass}, another call`,
    );
    const unknownUser = [record(approvalFor(actionClass, { state: 'used' }))];
    assertFails(checkApproval(STRICT, action, REQUESTER, unknownUser, NOW), refused, actionClass);
  }
});

test('a used lease-break or role-change approval never counts again', () => {
  for (const [actionClass, id] of [
    ['lease-break', 'l_1'],
    ['role-change', 'm_kim'],
  ] as const) {
    const records = [record(approvalFor(actionClass, { state: 'used' }), id)];
    assertFails(
      checkApproval(STRICT, ACTIONS[actionClass], REQUESTER, records, NOW),
      refusal(ACTIONS[actionClass], ['owner', 'operator'], 'used'),
      actionClass,
    );
  }
});

const protectedPaths = (...paths: string[]): Partial<Approval> => ({
  subject: { actionClass: 'protected-path', paths },
});
/** Approvals that look like the right one, and must not count. */
const NEAR_MISSES: [ActionClass, string, Partial<Approval>][] = [
  ...ACTION_CLASSES.map((actionClass): [ActionClass, string, Partial<Approval>] => [
    actionClass,
    'another person',
    { onBehalfOf: ANA },
  ]),
  ['destructive', 'another callHash', { callHash: OTHER_HASH }],
  ['destructive', 'a null callHash', { callHash: null }],
  [
    'destructive',
    'another class with the same callHash',
    { subject: SUBJECTS['protected-path'], callHash: HASH },
  ],
  ['protected-path', 'only one of the two paths', protectedPaths('package-lock.json')],
  ['protected-path', 'no paths', protectedPaths()],
  ['protected-path', 'a glob', protectedPaths('.github/**', 'package-lock.json')],
  ['protected-path', 'a parent folder', protectedPaths('.github', 'package-lock.json')],
  [
    'protected-path',
    'different capitals',
    protectedPaths('.github/workflows/CI.yml', 'package-lock.json'),
  ],
  [
    'protected-path',
    'another class with the same paths',
    { subject: { actionClass: 'destructive', operation: 'delete-files', paths: PATHS } },
  ],
  ['lease-break', 'another lease', { subject: { actionClass: 'lease-break', leaseId: 'l_2' } }],
  [
    'lease-break',
    'another class with the same id',
    { subject: { actionClass: 'role-change', memberId: 'l_1', role: 'operator' } },
  ],
  [
    'role-change',
    'another role',
    { subject: { actionClass: 'role-change', memberId: 'm_kim', role: 'owner' } },
  ],
  [
    'role-change',
    'another member',
    { subject: { actionClass: 'role-change', memberId: 'm_lee', role: 'operator' } },
  ],
  [
    'role-change',
    'another class with the same id',
    { subject: { actionClass: 'lease-break', leaseId: 'm_kim' } },
  ],
];

test('a near miss counts for nothing, whatever its state', () => {
  for (const [actionClass, name, changes] of NEAR_MISSES) {
    for (const state of APPROVAL_STATES) {
      const approval = approvalFor(actionClass, { state, ...changes });
      const usedBy = state === 'used' ? 'call_1' : null;
      assertFails(
        checkApproval(STRICT, ACTIONS[actionClass], REQUESTER, [record(approval, usedBy)], NOW),
        refusal(ACTIONS[actionClass], ['owner', 'operator'], 'none'),
        `${actionClass}, ${name}, ${state}`,
      );
    }
  }
});

test('a protected-path approval covers its own paths in any order, and fewer of them', () => {
  const [first = '', second = ''] = PATHS;
  const records = [record(approvalFor('protected-path', { state: 'approved' }))];
  for (const paths of [[first], [second], [second, first], [first, first]]) {
    const action = { actionClass: 'protected-path', callId: 'call_1', paths } as const;
    assertOk(
      checkApproval(STRICT, action, REQUESTER, records, NOW),
      { approvalId: 'a_1', firstUse: true },
      paths.join(),
    );
  }
});

const SAMS_PRINCIPALS: Principal[] = [SAM, 'agent:codex:s_9', 'subagent:claude-code:sub_1'];

test('an approval covers its person, whichever of their agents asked for it', () => {
  for (const actionClass of ACTION_CLASSES) {
    for (const requestedBy of SAMS_PRINCIPALS) {
      const records = [record(approvalFor(actionClass, { state: 'approved', requestedBy }))];
      assertOk(
        checkApproval(STRICT, ACTIONS[actionClass], REQUESTER, records, NOW),
        { approvalId: 'a_1', firstUse: true },
        `${actionClass}, ${requestedBy}`,
      );
    }
  }
});

const SOONER = '2027-03-05T06:00:00.000Z';
/** The earliest expiry wins, then the smallest id by code unit: `B` comes before `b`. */
const choices = (actionClass: ActionClass, state: ApprovalState): Approval[] => [
  approvalFor(actionClass, { id: 'a_0', state, expiresAt: EXPIRES }),
  approvalFor(actionClass, { id: 'a_b', state, expiresAt: SOONER }),
  approvalFor(actionClass, { id: 'a_B', state, expiresAt: SOONER }),
];

test('with several usable approvals, the choice does not depend on their order', () => {
  for (const actionClass of ACTION_CLASSES) {
    const action = ACTIONS[actionClass];
    const approved = [
      ...choices(actionClass, 'approved'),
      // None of these may be chosen, although they expire sooner.
      approvalFor(actionClass, { id: 'a_00', state: 'approved', expiresAt: NOW }),
      approvalFor(actionClass, { id: 'a_01', expiresAt: '2027-03-04T19:00:00.000Z' }),
    ].map((approval) => record(approval));
    for (const records of permutations(approved)) {
      assertOk(checkApproval(STRICT, action, REQUESTER, records, NOW), {
        approvalId: 'a_B',
        firstUse: true,
      });
    }
    const waiting = [
      ...choices(actionClass, 'pending'),
      approvalFor(actionClass, { id: 'a_00', expiresAt: NOW }),
      approvalFor(actionClass, { id: 'a_01', state: 'denied', requestedAt: NOW }),
    ].map((approval) => record(approval));
    const chosen = approvalFor(actionClass, { id: 'a_B', expiresAt: SOONER });
    for (const records of permutations(waiting)) {
      assertFails(
        checkApproval(STRICT, action, REQUESTER, records, NOW),
        pending(chosen, ['owner', 'operator']),
      );
    }
  }
});

test('ids are compared as text, not as numbers', () => {
  const records = ['a_9', 'a_10'].map((id) =>
    record(approvalFor('destructive', { id, state: 'approved' })),
  );
  for (const order of permutations(records)) {
    assertOk(checkApproval(STRICT, ACTIONS.destructive, REQUESTER, order, NOW), {
      approvalId: 'a_10',
      firstUse: true,
    });
  }
});

test('the approval this call already used comes before an unused one', () => {
  for (const actionClass of ['destructive', 'protected-path'] as const) {
    const records = [
      record(approvalFor(actionClass, { id: 'a_1', state: 'approved', expiresAt: SOONER })),
      record(approvalFor(actionClass, { id: 'a_2', state: 'used' }), 'call_1'),
      record(approvalFor(actionClass, { id: 'a_3', state: 'used', expiresAt: SOONER }), 'call_2'),
      record(approvalFor(actionClass, { id: 'a_4', expiresAt: SOONER })),
    ];
    for (const order of permutations(records)) {
      assertOk(checkApproval(STRICT, ACTIONS[actionClass], REQUESTER, order, NOW), {
        approvalId: 'a_2',
        firstUse: false,
      });
    }
  }
});

test('previous is the state of the newest covering request, then of the largest id', () => {
  const older = '2027-03-04T10:00:00.000Z';
  const newer = '2027-03-04T13:00:00.000Z';
  const at = (id: Id, state: ApprovalState, requestedAt: string, changes: Partial<Approval> = {}) =>
    approvalFor('destructive', { id, state, requestedAt, ...changes });
  const sets: [Previous, Approval[]][] = [
    ['denied', [at('a_1', 'denied', newer), at('a_2', 'used', older), at('a_3', 'expired', older)]],
    ['used', [at('a_1', 'used', newer), at('a_2', 'denied', older), at('a_3', 'expired', older)]],
    ['expired', [at('a_1', 'expired', newer), at('a_2', 'denied', older)]],
    // Expired by the clock, although the stored state does not say so yet.
    ['expired', [at('a_1', 'approved', newer, { expiresAt: NOW }), at('a_2', 'denied', older)]],
    ['expired', [at('a_1', 'pending', newer, { expiresAt: NOW }), at('a_2', 'used', older)]],
    // A tie goes to the largest id by code unit: `b` comes after `B`, and `9` after `10`.
    ['denied', [at('a_b', 'denied', newer), at('a_B', 'used', newer), at('a_1', 'expired', newer)]],
    ['used', [at('a_9', 'used', newer), at('a_10', 'denied', newer)]],
    // It is the newest request, not the one that expires last.
    ['used', [at('a_1', 'used', newer, { expiresAt: SOONER }), at('a_2', 'denied', older)]],
    // A newer request that does not cover the call says nothing about it.
    ['denied', [at('a_1', 'denied', older), at('a_2', 'used', newer, { callHash: OTHER_HASH })]],
    ['none', [at('a_1', 'denied', newer, { onBehalfOf: ANA })]],
    ['none', []],
  ];
  for (const [previous, approvals] of sets) {
    for (const order of permutations(approvals)) {
      const records = order.map((approval) =>
        record(approval, approval.state === 'used' ? 'call_other' : null),
      );
      assertFails(
        checkApproval(STRICT, ACTIONS.destructive, REQUESTER, records, NOW),
        refusal(ACTIONS.destructive, ['owner', 'operator'], previous),
        order.map(({ id }) => id).join(),
      );
    }
  }
});

test('an empty approvers list still gives a refusal with a next step', () => {
  const nobody = everyClass([...ROLES], []);
  for (const actionClass of ACTION_CLASSES) {
    const action = ACTIONS[actionClass];
    const waiting = approvalFor(actionClass);
    const none = checkApproval(nobody, action, REQUESTER, [], NOW);
    assertFails(none, refusal(action, [], 'none'), actionClass);
    const wait = checkApproval(nobody, action, REQUESTER, [record(waiting)], NOW);
    assertFails(wait, pending(waiting, []), actionClass);
  }
});

test('the approvers in a refusal are a copy of the policy', () => {
  for (const actionClass of ACTION_CLASSES) {
    for (const records of [[], [record(approvalFor(actionClass))]]) {
      const result = checkApproval(STRICT, ACTIONS[actionClass], REQUESTER, records, NOW);
      assert.ok(!result.ok && result.code !== 'invalidInput', actionClass);
      assert.notEqual(result.params.approvers, STRICT[actionClass].approvers, actionClass);
    }
  }
});

// --- requestApproval

type RequestInput = Parameters<typeof policyModule.requestApproval>[0];
const requestFor = (actionClass: ActionClass, changes: Partial<RequestInput> = {}) => ({
  id: 'a_new',
  subject: structuredClone(SUBJECTS[actionClass]),
  callHash: actionClass === 'destructive' ? HASH : null,
  requestedBy: 'agent:codex:s_7' as Principal,
  onBehalfOf: SAM as HumanPrincipal,
  ...changes,
});
const newApproval = (actionClass: ActionClass, changes: Partial<Approval> = {}): Approval => ({
  id: 'a_new',
  subject: SUBJECTS[actionClass],
  callHash: actionClass === 'destructive' ? HASH : null,
  state: 'pending',
  requestedBy: 'agent:codex:s_7',
  onBehalfOf: SAM,
  requestedAt: NOW,
  expiresAt: '2027-03-05T18:00:00.000Z',
  decidedBy: null,
  decidedAt: null,
  soleHumanSelfApproval: false,
  ...changes,
});

test('a new request is pending for 24 hours, for every class and requester', () => {
  for (const actionClass of ACTION_CLASSES) {
    for (const requestedBy of SAMS_PRINCIPALS) {
      assertOk(
        requestApproval(requestFor(actionClass, { requestedBy }), [], NOW),
        { approval: newApproval(actionClass, { requestedBy }), created: true },
        `${actionClass}, ${requestedBy}`,
      );
    }
  }
  for (const [now, expiresAt] of [
    ['2027-12-31T23:59:59.999Z', '2028-01-01T23:59:59.999Z'],
    ['2028-02-28T12:00:00.000Z', '2028-02-29T12:00:00.000Z'],
    ['2027-02-28T12:00:00.000Z', '2027-03-01T12:00:00.000Z'],
  ] as const) {
    assertOk(requestApproval(requestFor('lease-break'), [], now), {
      approval: newApproval('lease-break', { requestedAt: now, expiresAt }),
      created: true,
    });
  }
});

test('only a destructive approval keeps the callHash', () => {
  for (const actionClass of ACTION_CLASSES) {
    const callHash = actionClass === 'destructive' ? HASH : null;
    assertOk(
      requestApproval(requestFor(actionClass, { callHash: HASH }), [], NOW),
      { approval: newApproval(actionClass, { callHash }), created: true },
      actionClass,
    );
  }
});

test('asking again returns the pending approval as it is, until it expires', () => {
  for (const actionClass of ACTION_CLASSES) {
    const existing = approvalFor(actionClass);
    assertOk(
      requestApproval(requestFor(actionClass), [existing], BEFORE),
      { approval: existing, created: false },
      actionClass,
    );
    for (const now of [EXPIRES, AFTER]) {
      const result = requestApproval(requestFor(actionClass), [existing], now);
      assert.ok(result.ok, `${actionClass}, ${now}`);
      assert.equal(result.value.created, true, `${actionClass}, ${now}`);
      assert.equal(result.value.approval.id, 'a_new', `${actionClass}, ${now}`);
    }
  }
  const subset = requestFor('protected-path', {
    subject: { actionClass: 'protected-path', paths: ['package-lock.json'] },
  });
  const both = approvalFor('protected-path');
  assertOk(requestApproval(subset, [both], NOW), { approval: both, created: false });
});

test('an approval that is no longer pending does not stop a new request', () => {
  for (const actionClass of ACTION_CLASSES) {
    for (const state of APPROVAL_STATES.filter((each) => each !== 'pending')) {
      assertOk(
        requestApproval(requestFor(actionClass), [approvalFor(actionClass, { state })], NOW),
        { approval: newApproval(actionClass), created: true },
        `${actionClass}, ${state}`,
      );
    }
  }
});

test('a pending near miss does not stop a new request', () => {
  for (const [actionClass, name, changes] of NEAR_MISSES) {
    assertOk(
      requestApproval(requestFor(actionClass), [approvalFor(actionClass, changes)], NOW),
      { approval: newApproval(actionClass), created: true },
      `${actionClass}, ${name}`,
    );
  }
  for (const callHash of [null, HASH]) {
    assertOk(
      requestApproval(
        requestFor('destructive', { callHash: null }),
        [approvalFor('destructive', { callHash })],
        NOW,
      ),
      { approval: newApproval('destructive', { callHash: null }), created: true },
      `a request without a callHash, against ${callHash}`,
    );
  }
});

test('with several pending approvals, asking again returns the same one in any order', () => {
  for (const actionClass of ACTION_CLASSES) {
    const existing = [
      ...choices(actionClass, 'pending'),
      approvalFor(actionClass, { id: 'a_00', expiresAt: NOW }),
      approvalFor(actionClass, {
        id: 'a_01',
        state: 'approved',
        expiresAt: '2027-03-04T19:00:00.000Z',
      }),
    ];
    for (const order of permutations(existing)) {
      assertOk(requestApproval(requestFor(actionClass), order, NOW), {
        approval: approvalFor(actionClass, { id: 'a_B', expiresAt: SOONER }),
        created: false,
      });
    }
  }
});

// --- checkDecider

const member = (id: Id, state: Member['state'], role: Role = 'owner') => ({ id, role, state });
const BOTH = [member('m_sam', 'active'), member('m_ana', 'active')];
const DECISIONS = ['approved', 'denied'] as const;

const DECIDERS: [string, ApprovalPolicy, Record<ActionClass, Role[]>][] = [
  [
    'suggested',
    SUGGESTED,
    {
      destructive: ['owner', 'operator', 'contributor'],
      'protected-path': ['owner', 'operator'],
      'lease-break': ['owner', 'operator'],
      'role-change': ['owner'],
    },
  ],
  [
    'changed',
    CHANGED,
    {
      destructive: ['owner'],
      'protected-path': ['contributor'],
      'lease-break': [],
      'role-change': ['operator'],
    },
  ],
];

test("the policy decides which roles may decide someone else's request, for every class", () => {
  for (const [name, policy, allowed] of DECIDERS) {
    for (const actionClass of ACTION_CLASSES) {
      for (const role of ROLES) {
        for (const decision of DECISIONS) {
          const label = `${name}, ${actionClass}, ${role}, ${decision}`;
          const decider = { principal: ANA, role } as const;
          const members = [member('m_sam', 'active'), member('m_ana', 'active', role)];
          const result = checkDecider(policy, approvalFor(actionClass), decider, decision, members);
          if (allowed[actionClass].includes(role)) {
            assertOk(result, { soleHumanSelfApproval: false }, label);
          } else assertFails(result, roleDenied(role, allowed[actionClass]), label);
        }
      }
    }
  }
});

test('a viewer never decides, even when the policy lists viewers', () => {
  const viewer = { principal: ANA, role: 'viewer' } as const;
  for (const [approvers, needs] of [
    [
      ['viewer', 'owner', 'operator'],
      ['owner', 'operator'],
    ],
    [['viewer'], []],
  ] satisfies [Role[], Role[]][]) {
    for (const actionClass of ACTION_CLASSES) {
      const policy = everyClass([], approvers);
      const result = checkDecider(policy, approvalFor(actionClass), viewer, 'approved', BOTH);
      assertFails(result, roleDenied('viewer', needs), actionClass);
    }
  }
});

test('the roles in a refusal are a copy of the policy', () => {
  const decider = { principal: ANA, role: 'contributor' } as const;
  const result = checkDecider(STRICT, approvalFor('destructive'), decider, 'approved', BOTH);
  assert.ok(!result.ok && result.params.reason === 'role');
  assert.notEqual(result.params.needs, STRICT.destructive.approvers);
});

test('only a person decides, before anything else is checked', () => {
  const alone = [member('m_sam', 'active')];
  for (const principal of [
    'agent:claude-code:s_1',
    'agent:codex:s_2',
    'subagent:codex:sub_2',
    'system',
  ] satisfies Principal[]) {
    for (const role of ROLES) {
      for (const decision of DECISIONS) {
        for (const members of [alone, BOTH]) {
          const approval = approvalFor('destructive', { requestedBy: principal });
          const result = checkDecider(STRICT, approval, { principal, role }, decision, members);
          assertFails(result, PERSON_ONLY, `${principal}, ${role}, ${decision}`);
        }
      }
    }
  }
});

test('nobody decides their own request, however they made it, while another member is active', () => {
  for (const actionClass of ACTION_CLASSES) {
    for (const requestedBy of SAMS_PRINCIPALS) {
      for (const role of ROLES) {
        for (const decision of DECISIONS) {
          const approval = approvalFor(actionClass, { requestedBy });
          const decider = { principal: SAM, role } as const;
          assertFails(
            checkDecider(STRICT, approval, decider, decision, BOTH),
            OWN_REQUEST,
            `${actionClass}, ${requestedBy}, ${role}, ${decision}`,
          );
        }
      }
    }
  }
});

test('onBehalfOf says whose request it is, not requestedBy', () => {
  const approval = approvalFor('destructive', { requestedBy: ANA, onBehalfOf: SAM });
  const ana = { principal: ANA, role: 'owner' } as const;
  const sam = { principal: SAM, role: 'owner' } as const;
  assertOk(checkDecider(STRICT, approval, ana, 'approved', BOTH), { soleHumanSelfApproval: false });
  assertFails(checkDecider(STRICT, approval, sam, 'approved', BOTH), OWN_REQUEST);
});

test('only the one active member decides their own request', () => {
  const table: [string, ReturnType<typeof member>[], alone: boolean][] = [
    ['alone', [member('m_sam', 'active')], true],
    ['one invited', [member('m_sam', 'active'), member('m_ana', 'invited')], true],
    ['one forgotten', [member('m_ana', 'forgotten'), member('m_sam', 'active')], true],
    [
      'invited and forgotten ones',
      [member('m_ana', 'invited'), member('m_sam', 'active'), member('m_lee', 'forgotten')],
      true,
    ],
    ['two active', BOTH, false],
    ['an active viewer', [member('m_sam', 'active'), member('m_kim', 'active', 'viewer')], false],
    ['someone else is the active one', [member('m_ana', 'active')], false],
    ['decider forgotten', [member('m_ana', 'active'), member('m_sam', 'forgotten')], false],
    ['decider only invited', [member('m_sam', 'invited')], false],
    ['nobody', [], false],
  ];
  const sam = { principal: SAM, role: 'owner' } as const;
  for (const [name, members, alone] of table) {
    for (const actionClass of ACTION_CLASSES) {
      for (const decision of DECISIONS) {
        const label = `${name}, ${actionClass}, ${decision}`;
        const result = checkDecider(STRICT, approvalFor(actionClass), sam, decision, members);
        if (alone) assertOk(result, { soleHumanSelfApproval: decision === 'approved' }, label);
        else assertFails(result, OWN_REQUEST, label);
      }
    }
  }
});

test('the only person decides their own request even when the policy excludes their role', () => {
  const alone = [member('m_sam', 'active')];
  const owner = { principal: SAM, role: 'owner' } as const;
  for (const approvers of [[], ['operator']] satisfies Role[][]) {
    const policy = everyClass([...ROLES], approvers);
    for (const actionClass of ACTION_CLASSES) {
      for (const requestedBy of SAMS_PRINCIPALS) {
        const approval = approvalFor(actionClass, { requestedBy });
        for (const decision of DECISIONS) {
          assertOk(
            checkDecider(policy, approval, owner, decision, alone),
            { soleHumanSelfApproval: decision === 'approved' },
            `${actionClass}, ${requestedBy}, ${decision}`,
          );
        }
      }
    }
  }
});

test("the only person decides someone else's old request by role, not as a self-approval", () => {
  const members = [member('m_ana', 'forgotten'), member('m_sam', 'active')];
  const sam = { principal: SAM, role: 'owner' } as const;
  const old = approvalFor('destructive', { onBehalfOf: ANA });
  for (const decision of DECISIONS) {
    assertOk(checkDecider(STRICT, old, sam, decision, members), { soleHumanSelfApproval: false });
    const operatorsOnly = everyClass([...ROLES], ['operator']);
    assertFails(
      checkDecider(operatorsOnly, old, sam, decision, members),
      roleDenied('owner', ['operator']),
    );
  }
});

test('whether someone may decide does not depend on the state of the approval', () => {
  const ana = { principal: ANA, role: 'owner' } as const;
  const sam = { principal: SAM, role: 'owner' } as const;
  for (const state of APPROVAL_STATES) {
    const approval = approvalFor('destructive', { state });
    const byAna = checkDecider(STRICT, approval, ana, 'approved', BOTH);
    assertOk(byAna, { soleHumanSelfApproval: false }, state);
    assertFails(checkDecider(STRICT, approval, sam, 'approved', BOTH), OWN_REQUEST, state);
  }
});

// --- expireApprovals

test('expireApprovals returns copies of just the ones that have expired, in order', () => {
  const approvals = ACTION_CLASSES.flatMap((actionClass) =>
    [...APPROVAL_STATES].reverse().flatMap((state) =>
      [AFTER, EXPIRES, BEFORE].map((expiresAt) =>
        approvalFor(actionClass, {
          id: `${actionClass}_${state}_${expiresAt === AFTER ? 3 : expiresAt === EXPIRES ? 2 : 1}`,
          state,
          expiresAt,
        }),
      ),
    ),
  );
  const result = expireApprovals(approvals, EXPIRES);
  const due = approvals.filter(({ id }) => /_(pending|approved)_[12]$/.test(id));
  assert.equal(due.length, ACTION_CLASSES.length * 4);
  assertOk(
    result,
    due.map((approval) => ({ ...approval, state: 'expired' })),
  );
  assert.ok(result.ok);
  for (const [at, expired] of result.value.entries()) assert.notEqual(expired, due[at]);
});

test('expireApprovals returns an empty list when nothing has expired', () => {
  assertOk(expireApprovals([], NOW), []);
  assertOk(expireApprovals([approvalFor('destructive')], BEFORE), []);
});

// --- now

test('a bad now is refused by every function that takes one', () => {
  for (const now of [
    '',
    'now',
    'Invalid Date',
    '2027-03-04',
    '2027-03-04T12:00:00Z',
    '2027-03-04T12:00:00.00Z',
    '2027-03-04T12:00:00.0000Z',
    '2027-03-04T12:00:00.000',
    '2027-03-04T12:00:00.000z',
    '2027-03-04t12:00:00.000Z',
    '2027-03-04 12:00:00.000Z',
    '2027-03-04T12:00:00.000+00:00',
    ' 2027-03-04T12:00:00.000Z',
    '2027-03-04T12:00:00.000Z\n',
    '+002027-03-04T12:00:00.000Z',
    '1804161600000',
    '2027-00-04T12:00:00.000Z',
    '2027-13-04T12:00:00.000Z',
    '2027-03-00T12:00:00.000Z',
    '2027-04-31T12:00:00.000Z',
    '2027-02-29T12:00:00.000Z',
    '2027-03-04T24:00:00.000Z',
    '2027-03-04T12:60:00.000Z',
    '2027-03-04T12:00:60.000Z',
  ]) {
    const label = JSON.stringify(now);
    for (const actionClass of ACTION_CLASSES) {
      const approval = approvalFor(actionClass);
      for (const records of [[], [record(approval)]]) {
        const checked = checkApproval(STRICT, ACTIONS[actionClass], REQUESTER, records, now);
        assertFails(checked, BAD_NOW, label);
      }
      for (const existing of [[], [approval]]) {
        assertFails(requestApproval(requestFor(actionClass), existing, now), BAD_NOW, label);
        assertFails(expireApprovals(existing, now), BAD_NOW, label);
      }
    }
  }
});

test('29 February is a valid now in a leap year', () => {
  assertOk(expireApprovals([], '2028-02-29T00:00:00.000Z'), []);
});

test('a bad now is refused even when no approval is needed', () => {
  const free = everyClass([], ['owner']);
  assertFails(checkApproval(free, ACTIONS.destructive, REQUESTER, [], 'yesterday'), BAD_NOW);
});

test('a request that names no path is covered by nothing', () => {
  const subject: ApprovalSubject = { actionClass: 'protected-path', paths: [] };
  const input = { id: 'a_2', subject, callHash: null, requestedBy: SAM, onBehalfOf: SAM } as const;
  const result = requestApproval(input, [approvalFor('protected-path')], NOW);
  assert.ok(result.ok);
  assert.equal(result.value.created, true);
  assert.equal(result.value.approval.id, 'a_2');
});

test('a viewer does not decide their own request, even alone in the room', () => {
  const members = [{ id: 'm_sam', role: 'viewer', state: 'active' }] as const;
  const decider = { principal: SAM, role: 'viewer' } as const;
  const approval = approvalFor('destructive');
  assertFails(checkDecider(STRICT, approval, decider, 'approved', members), OWN_REQUEST);
});
