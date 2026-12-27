# D-105: What a member sees of private activity

- **Status:** Decided, 2026-12-26, by the Room lead (KC-104).

## Context

The brief wants one pure filter on every read path. Brief §3 shows `private` items to the member, owners
and operators. The contract adds the person an item is addressed to, and makes leases and approvals
visible to everyone. This record follows the contract.

The contract does not say what happens to lease and approval events, or to a visible event whose
`causation_id` names a hidden one.

## Decision

1. **Lease and approval events are visible to every member**, from private sessions too, like the leases
   and approvals themselves. They hold paths, ids, times, fences and the kind of action, never text.
   The envelope is visible too. For a private session it tells every member who acted (with the id of the
   session or sub-agent), for which person, with which client and model, when, and that the channel is
   private. Events with the same `correlation_id` came from the same prompt or command. The prompt itself
   stays hidden.
2. **Handoff and nudge events follow their item.** A private `handoff.posted` or `nudge.sent` is visible to
   the person it is addressed to. A private `handoff.accepted` or `nudge.read` does not name the sender,
   so the sender sees that state on the item instead of in the log.
3. **An event is shown whole or not at all.** Removing a field would break its hash. So a visible event can
   name a hidden one in `causation_id` or `prev_hash`. That tells members that a private event exists,
   and nothing about it. Asking for the hidden event gives `notFound`.
4. **Anything unclear is hidden.** An unknown role sees nothing. A channel that is not `shared` counts as
   `private`.
5. **Counts, `more` and cursors are worked out after filtering**, so they never include hidden items.

## Considered

- Hiding lease events from private sessions: the lease is visible anyway, and a log without its grant
  would look wrong to `koala audit`.
- Blanking `causation_id`: members could no longer check the hash of an event they can see.
