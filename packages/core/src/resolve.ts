/**
 * KC-102. Works out who is acting: a person, their agent session, or one of its sub-agents.
 *
 * Purity: pure.
 * Reads: only its arguments.
 *
 * An actor that cannot be resolved is refused. It is never taken for the person or an owner.
 */
import { LIMITS } from './api.ts';
import type { ErrorParams, Failure } from './errors.ts';
import type { Id } from './ids.ts';
import type { AgentClient, HumanPrincipal, Principal } from './principals.ts';
import type { Result } from './result.ts';

/** The most sub-agents in a chain, counting the one that is acting. */
export const SUBAGENT_HOP_LIMIT = LIMITS.subagentHops;

export interface KnownSession {
  sessionId: Id;
  client: AgentClient;
  memberId: Id;
  ended: boolean;
}

export interface KnownSubagent {
  subagentId: Id;
  sessionId: Id;
  /** `null` when the session itself started it. */
  parentSubagentId: Id | null;
}

/** Who the request says is acting. The member comes from the token. */
export interface ActorClaim {
  memberId: Id;
  /** `null` when a person is acting. */
  sessionId: Id | null;
  /** `null` when no sub-agent is acting. */
  subagentId: Id | null;
}

export interface Actor {
  principal: Principal;
  onBehalfOf: HumanPrincipal;
  memberId: Id;
  sessionId: Id | null;
}

type Unresolved = Failure<'principalUnresolved'>;

const refuse = (
  reason: ErrorParams['principalUnresolved']['reason'],
): Result<never, Unresolved> => ({ ok: false, code: 'principalUnresolved', params: { reason } });

export function resolveActor(
  claim: ActorClaim,
  known: {
    sessions: ReadonlyMap<Id, KnownSession>;
    subagents: ReadonlyMap<Id, KnownSubagent>;
  },
  options: { allowEnded?: boolean } = {},
): Result<Actor, Unresolved> {
  const { memberId, sessionId, subagentId } = claim;
  const onBehalfOf: HumanPrincipal = `human:${memberId}`;
  const actor = (principal: Principal): Result<Actor, Unresolved> => ({
    ok: true,
    value: { principal, onBehalfOf, memberId, sessionId },
  });

  // An id can be missing at run time, whatever its type says. Two missing ids are not the same id.
  if (!memberId) return refuse('unknown-session');
  if (sessionId === null)
    return subagentId === null ? actor(onBehalfOf) : refuse('unknown-session');

  const session = known.sessions.get(sessionId);
  if (!sessionId || session?.sessionId !== sessionId || session.memberId !== memberId) {
    return refuse('unknown-session');
  }
  if (session.ended && !options.allowEnded) return refuse('session-ended');
  if (subagentId === null) return actor(`agent:${session.client}:${sessionId}`);

  const visited = new Set<Id>();
  let current = subagentId;
  for (let hop = 0; hop < SUBAGENT_HOP_LIMIT; hop++) {
    const subagent = known.subagents.get(current);
    if (!current || subagent?.subagentId !== current || subagent.sessionId !== sessionId) {
      return refuse('unknown-subagent');
    }
    const parent = subagent.parentSubagentId;
    if (parent === null) return actor(`subagent:${session.client}:${subagentId}`);
    visited.add(current);
    if (visited.has(parent)) return refuse('cycle');
    current = parent;
  }
  return refuse('too-deep');
}
