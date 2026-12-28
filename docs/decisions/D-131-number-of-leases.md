# D-131: A member holds at most 200 leases

- **Status:** Decided, 2026-12-28, by the Room lead (KC-150, issue #128).

## Context

D-113 and D-120 limit the characters in a member's globs, not the number of leases. The security review (KC-141) held 1,400 leases on
globs of one and two letters. For every path of a tool call, core sorted all leases again and compared each with every proof. One
`POST /v1/decide` with 200 paths and 200 proofs took about a second, and nobody else got an answer in that time.

## Decision

1. **A member holds at most 200 leases**, live and pending, with those kept for them. A claim that adds one beyond that is
   `invalidInput` for `globs`, `too-many`. One decision takes at most 200 proofs, so more leases could not all be proven anyway.
2. **What adds no lease is never refused for this:** renewing, taking over, and merging leases into one. Splitting a lease adds one, so it is.
3. **A handoff may go over the limit**, as in D-113 point 2. It adds no lease to the room.
4. **Core works out the leases and the proofs once for each request**, and not for each path. A test counts how often it looks
   at them, because a time limit would fail on a busy machine.

## Known limits

- The room has no limit of its own (D-120 point 5), so the cost still grows with the number of members who hold the most they can.
- The message of `too-many` says to send fewer at a time. Here it means to give leases back, which the contract explains.
