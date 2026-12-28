# D-113: Limits on leases, and what an approval is asked for

- **Status:** Decided, 2026-12-27, by the Room lead (KC-113).

## Context

D-104 says that very long globs are slow to compare, and that the limits on a claim must become tighter before the
server accepts one. The contract also leaves open what the server does with an `approvalId` nobody needed, and
how it finds the call that an approval is asked for.

## Decision

1. **The globs of one claim have at most 2,048 characters together.** A longer claim is `invalidInput` for `globs`,
   `too-long`. 50 globs of 40 characters still fit. It was 4,096 until D-120.
2. **The leases a member holds, live and pending, have at most 8,192 characters of globs together**, with the new claim.
   It was 16,384 until D-120.
   Beyond that a claim gets the same answer. Renewing or taking over what is already theirs is never refused for this.
   So one member can't make everybody's claims slow. Handoffs are not limited, because they add no globs, but what was
   handed to a member counts. A conflict with someone else is reported before this limit. The comparison itself
   became much faster in KC-124, which also covers `POST /v1/decide`.
3. **An `approvalId` that is not needed is ignored.** The action goes ahead, and its event says `approvalId: null`. When one
   is needed and none was sent, the server uses the approved one it finds (D-106).
4. **An approval for a call is worked out again from the recorded call**, with the policy of now: the first approval that the
   call still lacks, protected paths before destructive. The call is the newest one with that `callId` by the same
   person, from any of their sessions. When it lacks none, or was never recorded, the answer is `notFound`.
5. **An approval for a lease break or a role change is used up with the action**, in the same transaction. `approval.used`
   comes first. Its `usedBy` is the id of the lease or the member.
6. **An approval can be asked for only if it can matter:** the lease must exist and not be over, and the member must not be
   forgotten. Otherwise the answer is `notFound`.
7. **Leases that a claim changes have events too**, before that of the claim: `lease.renewed` with the globs that are left,
   or `lease.released` when none are. Renewing one's own pending lease is `lease.renewed`.
8. **An unknown `cursor` is `notFound`**, like an unknown `after` in the log.
9. **Every member can see every approval and lease**, as D-105 says of their events.
10. **A glob that redaction would change is refused** as `bad-format`, in a claim, a task and the protected paths. Every member
    sees globs, also in a conflict, so a secret must not get in. Storing it redacted would protect other paths than
    the ones named. The paths of a tool call are not refused, because the file may exist. A claim for its folder covers it.

## Known limits

- The cost of comparing grows with the number of members who hold the most they can. The slowest claim that was found takes
  0.06 to 0.08 s for each of them, and the slowest `POST /v1/decide`, with 200 paths of 64 parts, 0.8 to 1 s. Ordinary
  globs are far from this. KC-115 then measured up to 0.145 s for each member. All of these are from before D-120, which halved
  both limits, so a claim takes between a quarter and a third of that. It also decides that the room gets no limit of its own.
- None of this counted leases. A member with very many short ones made every decision slow, so D-131 limits their number.

## Considered

- A time limit on comparing: the answer would depend on how busy the machine is.
- Refusing an `approvalId` that is not needed: a policy change between asking and acting would fail an allowed action.
