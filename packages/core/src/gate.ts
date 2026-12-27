/**
 * KC-102. Which role may call which endpoint, and which tool actions it may take.
 *
 * Purity: pure.
 * Reads: its arguments and `ENDPOINTS`.
 */
import { ENDPOINTS, type Endpoint } from './api.ts';
import type { Failure } from './errors.ts';
import type { ToolAction } from './events.ts';
import type { Principal, Role } from './principals.ts';
import type { Result } from './result.ts';

type Gate = Result<null, Failure<'roleDenied'>>;

const EDITORS: readonly Role[] = ['owner', 'operator', 'contributor'];

const allow = (): Gate => ({ ok: true, value: null });

/** `needs` is copied, so a caller cannot change the rule. */
const needsRole = (role: Role, needs: readonly Role[]): Gate => ({
  ok: false,
  code: 'roleDenied',
  params: { reason: 'role', role, needs: [...needs] },
});

/** The first check on every request. The endpoint may add its own. An unknown one lets nobody in. */
export function checkEndpoint(endpoint: Endpoint, role: Role, principal: Principal): Gate {
  // Typed code can't pass another endpoint, but a name such as `constructor` would find something here.
  if (!Object.hasOwn(ENDPOINTS, endpoint)) return needsRole(role, []);
  const { roles, agents } = ENDPOINTS[endpoint];
  if (roles === null) return allow();
  if (!agents && !principal.startsWith('human:')) {
    return { ok: false, code: 'roleDenied', params: { reason: 'person-only' } };
  }
  return roles.includes(role) ? allow() : needsRole(role, roles);
}

/** A viewer may only read. */
export function checkToolAction(role: Role, action: ToolAction): Gate {
  if (role === 'viewer' && action === 'read') return allow();
  return EDITORS.includes(role) ? allow() : needsRole(role, EDITORS);
}
