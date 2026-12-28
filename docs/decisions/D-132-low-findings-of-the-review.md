# D-132: New owners, revoked approvers, second invites and idle connections

- **Status:** Decided, 2026-12-28, by the Room lead (KC-152, issue #129).

## Context

The security review (KC-141) had four findings of low severity in the server. Two of them need an owner, whom the room trusts.

## Decision

1. **Adding an owner or operator needs what raising a member needs.** An approval names a member, and a new one has no id yet. So the server refuses with
   `approvalRequired` whenever the policy asks this owner for an approval of a role change. They add the person with another role and raise it
   with an approval. By default the policy asks nobody for one, so nothing changes for most rooms.
2. **When a member's access ends, the approvals they gave and nobody has used become `expired`**, with one `approval.expired` each. That covers
   revoking and forgetting. Used ones stay as they are. A change of role leaves approvals alone: the person had the right when they decided.
3. **A second invite stays possible, and the threat model describes it.** People need it for another computer. The log and the dashboard show that the member joined
   again. Telling the member directly is not built.
4. **One address gets at most 150 of the 200 connections.** One more is closed before anything is read. A token may send 100 requests at once (D-111), so a
   lower limit would break off requests that are allowed. An IPv6 address counts by its first half, as for the request limits.

## Known limits

- Someone with two or more addresses can still take all connections until the time limits close them. The server is for private networks.
- The message of `approvalRequired` says to request approval. For a new member that is possible only after adding them, which the contract explains.
