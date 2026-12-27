# D-115: Goal, decisions, tasks, handoffs and nudges on the server

- **Status:** Decided, 2026-12-27, by the Room lead (KC-119).

## Context

The contract says what these items look like and who sees them. It leaves open some checks between them, and what the
log says about private ones.

## Decision

1. **Every text is redacted before it is stored**, with core's `redact`, as brief §10 asks. The answer shows the stored text.
   So does a branch or worktree name. Globs and ids are kept as they are.
2. **The event of a handoff or nudge is private when the item or the session is.** A private nudge from a shared session
   never shows in the shared log. Accepting and reading use the item's channel in the same way.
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

## Considered

- Refusing text with a secret in it: the member would have to find it first, and the text is useful without it.
- Keeping old goals: nothing shows them, and retention would have to cover them.
