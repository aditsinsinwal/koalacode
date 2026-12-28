# D-122: What an event tells about a private session

- **Status:** Decided, 2026-12-28, by the Room lead (KC-133, #82).

## Context

Every member can see the events of leases and approvals (D-105). From a private session they still said `channel: "private"`, so
`GET /v1/events` told everyone that the session was private, also when all it did was send a shared handoff with leases. And a
shared event could name a private one as its cause, so others learned that this event exists.

## Decision

1. **Every event of a lease or an approval is `shared`**, also from a private session. Now everything that every member sees says so.
   This adds to D-116 point 8.
2. **A `causation_id` is kept only if everyone who can see the new event can see the cause as well.** So the cause has to be an event that every
   member sees, unless the new event is private and addressed to nobody. This replaces D-112 point 10, where it was enough that the sender could see it.
3. **Stored events stay as they are**, because their hashes cover both fields. The filter still opens an old lease event with a private
   channel.

## Known limits

- **Events stored before this change may still say `private`**, or name a hidden cause.
- **A member whose role changes later can lose sight of a cause that was kept.** The log never changes, so its id stays.
- **A chain of causes ends where a private session begins**, for its own member too, when the next event is shared.
- The events still name the session, its client and its model, as before.
- Gaps in `prev_hash` still show that there are events which one can't see (D-105).

## Considered

- Saying in the contract that the channel tells the session's: honest, but it keeps a leak that costs nothing to close.
- Hiding the field when the event is read: then its hash can't be checked.
