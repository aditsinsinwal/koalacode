# D-116: What the server puts into a brief

- **Status:** Decided, 2026-12-27, by the Room lead (KC-125).

## Context

Core renders the brief from what it is given (D-107), and trusts the caller to leave out what the member can't see.
Open are what the cursor is, how far back a delta goes, and where a lease that ended is kept.

## Decision

1. **The cursor is the id of the newest event the member can see.** An event they can't see never moves it, so it
   doesn't tell them that something private happened.
2. **A delta that isn't possible becomes a full brief**, with `kind: "full"` and a new cursor. That is so when `since` is unknown, when the
   member can't see that event, when it is more than 7 days old, or when more than 1,000 visible events follow it. The first two
   look the same, so nobody learns which it was.
3. **Everything is filtered before it is rendered:** handoffs as in their list, unread nudges to this member only, approvals as in
   `GET /v1/status`, and events as in the log. Counts and "left out" numbers come from the filtered items.
4. **A lease that ended is kept for 7 days**, as it was, so a delta can say whose it was. Older ones are deleted when another ends.
5. **The activity digest counts the visible events among the newest 500 of the log.**
6. **The reader of a delta is who acts:** the session or sub-agent, or the person outside a session.
7. **Asking for a brief changes nothing.** It marks no nudge as read and records no event.

## Considered

- `notFound` for a cursor that can't be used: each client would need a second request at the start of a session.
- A counter as the cursor: gaps in it would show how much happened in private.
- Finding ended leases in the log: a grant can be far back, or pruned.
