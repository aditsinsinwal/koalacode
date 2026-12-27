# D-117: Changing members and settings

- **Status:** Decided, 2026-12-27, by the Room lead (KC-126).

## Context

The contract says what `PATCH /v1/members/{id}` and `PATCH /v1/settings` take. Open are what a change does to work
that is under way, and what is recorded when nothing changes.

## Decision

1. **A change is made whole or not at all.** When the name is taken, or the role change lacks its approval, the caps in the same
   request stay as they are too.
2. **What is already so is not a change.** It needs no approval, uses none up and records no event. The answer is the same as after a
   change. `changed` in an event names only what really differs. The order of keys doesn't matter, but that of a list does.
3. **A new role, cap or setting counts from the next request**, also for sessions and approvals that exist. The caps
   count what the member already did today.
4. **A member who becomes a viewer loses their leases**, live and kept, with a `lease.released` each before
   `member.role-changed`. They can't write any more, so the leases would only be in the way of others. Their sessions, tasks and
   handoffs stay.
5. **An owner can give up the role only while another owner can still get in**: one who is active and has a usable token, as
   for a revoke (D-111). Otherwise the answer is `invalidInput` for `role`, `last-owner`. This is checked before the approval.
6. **An invited member can be changed too.** A forgotten one is `notFound`.
7. **The room's name is redacted before it is stored**, also when the room is made, because joining and the status show it to
   everyone. If the markers make it longer than 64 characters, it is cut there, as in D-115 point 11.
8. **`forget` is part of KC-121**, with `export`, because it has to know every place that holds text.

9. **The events of one request come in this order:** `approval.used`, `lease.released`, `member.role-changed`, `member.changed`.
10. **`GET /v1/members` lists forgotten members too**, under the name that replaced theirs. Items they made still point to them.

## Known limits

- A handoff to someone who became a viewer stays open, and they can't accept it (D-115). It can be accepted once they have
  another role.

## Considered

- Refusing a request that changes nothing: a repeated request after a lost answer would look like a mistake.
- Letting leases of a new viewer run out: others could wait up to 8 hours for someone who can't write.
