# D-108: How usage is counted

- **Status:** Decided, 2026-12-26, by the Room lead (KC-107).

## Context

The owner can cap tool calls and approval requests per member per day. The contract says that caps reset at
00:00 UTC, that a call counts once however often it is asked, and that a denied call counts too.

## Decision

1. **A cap of 500 allows 500 calls.** The next new one gets `capReached`.
2. **A call refused with `capReached` does not count.** So a raised cap works at once. Calls refused before the cap
   is checked, for example because of a viewer's role, do count, so the number shown can pass the cap.
3. **A call that already counted is never refused by the cap**, even at the limit or after midnight. A client may
   have to ask twice for one call.
4. **A call belongs to the day it was first asked.**
5. **Getting back a request that is already pending does not count** as a new approval request.
6. **Lowering a cap below today's use refuses new calls only.** Nothing is taken back.
7. **All of a member's sessions and sub-agents share one count.**
8. **The server decides whether a call already counted**, by looking for the same person, `callId` and `callHash` on
   any day (D-112), leaving out answers of `capReached` (for M3). Another member's `callId` never matches.
