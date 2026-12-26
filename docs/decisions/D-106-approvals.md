# D-106: Who approves, and which approval counts

- **Status:** Decided, 2026-12-26, by the Room lead (KC-105).

## Context

The brief bans approving your own request, except when you are the only person in the room with a role.
The contract says when an approval covers a call. These cases were still open. One of them, #6 item 5,
asked how `/koala approve` can work, because an agent session may not decide an approval.

## Decision

1. **`/koala approve` never decides anything inside an agent session.** It shows the request and sends the
   person to the dashboard, or to `koala approve` in their own terminal. The server refuses an agent
   with `person-only`.
2. **Only active members count as people with a role.** Someone who is invited but has not joined can't
   decide yet, so the owner would otherwise wait for nobody.
3. **The only person in the room may decide their own request, whatever the policy's approver roles.**
   Otherwise the request could never be answered. A viewer still decides nothing.
4. **With two or more active members, nobody decides their own request**, even when nobody else has a role
   that may approve. The owner can change the policy or a role.
5. **`soleHumanSelfApproval` is set only when the request is approved**, not when it is denied.
6. **A call can need two approvals**, for example to delete a protected file. It gets one refusal at a
   time: `protectedPath` first. Nothing is used up until the call is allowed. Then both are, and
   `approvalId` names the destructive one.
7. **An approved request also ends after its 24 hours**, counted from when it was asked for.
8. **A new request is allowed after a denial.** For a destructive action, a lease break or a role change,
   `previous` says that the last one was denied. `protectedPath` has no such field, so there the earlier
   request shows only in the list of approvals.
9. **The server finds the approval itself.** When a lease break or a role change sends an `approvalId` that is
   not the one found, the answer is `approvalRequired` (for the server tasks in M3).

## Considered

- Counting invited members: a room would lock its owner out from the first invite until someone joins.
- One approval for both classes: an approver for deletions could then open protected paths.
