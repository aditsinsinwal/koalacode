# D-115: Goal, decisions, tasks, handoffs and nudges on the server

- **Status:** Decided, 2026-12-27, by the Room lead (KC-119).

## Context

The contract says what these items look like and who sees them. It leaves open some checks between them, and what the
log says about private ones.

## Decision

1. **Every text is redacted before it is stored**, with core's `redact`, as brief §10 asks. The answer shows the stored text.
   So does a branch or worktree name. Ids are kept as they are, and a glob with a secret is refused (D-113, 10).
2. **The event of a private handoff or nudge is private.** A private nudge from a shared session never shows in the shared log.
   Accepting and reading use the item's channel in the same way. The event of a shared nudge is private when the session is,
   and that of a shared handoff is shared (D-116, 8).
3. **What an item names must exist**, or the answer is `notFound`: the replaced decision, a task, leases, and a member who is
   not forgotten. A private handoff that the caller can't see doesn't exist for them.
4. **Any session of the recipient may accept a handoff**, whatever `to.client` says. The client is a hint for who is
   shown it: a new session gets the open handoffs for its member that name its client or none.
5. **Accepting is possible once.** Leases that others block or that ran out are left out. `leaseIds` in the event
   and in the stored handoff keep what was handed over; the answer has the leases that moved.
6. **A task changes only if a sent value differs.** Otherwise nothing is recorded and `updatedAt` stays. An assignee is checked with
   `expectedAssigneeId` first, and a refusal changes nothing.
7. **`GET /v1/nudges` lists only one's own**, sent or received, also for an owner. Only the addressee can mark one as read, once.
8. **Lists are newest first, and `cursor` is the id of the last item**, as for approvals. One that is unknown, or that the caller
   can't see, is `notFound`.
9. **A claim may name any existing task.** It doesn't assign it.
10. **A handoff can't go to a viewer**, who could never accept it. The answer is `invalidInput` for `to.memberId` with
    `not-allowed`. A nudge can, and it can go to oneself, for another session of one's own.
11. **Lengths and changes are taken from the redacted text**, so the same secret sent twice is no change. A text that
    redaction made longer than its limit is cut to the limit.
12. **A handoff accepted outside a session keeps its leases for the person.** They get them with their next claim.
13. **`unread=false` filters nothing**, like leaving it out.
14. **`branch` finds the tasks with exactly that branch name**, upper and lower case apart, and all of them, since two tasks can share
    a branch. The name asked for is redacted like a stored one, so a branch with a secret in its name is still found. Two
    names that differ only in the secret match each other. (KC-136)

## Known limits

- The leases of a private handoff are open, as D-105 says. So others see that leases are kept for someone, but not the
  handoff, its id or its text.

## Considered

- Refusing text with a secret in it: the member would have to find it first, and the text is useful without it.
- Keeping old goals: nothing shows them, and retention would have to cover them.
