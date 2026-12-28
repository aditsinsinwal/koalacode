# D-121: Deleting what is older than the owner wants

- **Status:** Decided, 2026-12-28, by the Room lead (KC-120).

## Context

The owner sets how long events and content are kept (brief §10). Until now nothing was ever deleted. Open are what counts as old,
how the rest of the log stays verifiable, and what happens to records that belong to neither.

## Decision

1. **It runs when the server starts, and once on every new UTC day.** The server looks every 10 minutes, because a laptop that slept misses a
   timer of a day. When it fails, the server says so, goes on, and tries again at the next look.
2. **Older means that more than the set number of days has passed**, by the store's time. `until-deleted` deletes nothing. The two settings
   don't affect each other.
3. **Events go from the oldest on, without gaps.** A signed checkpoint holds the id and hash of the last one deleted, so the next event's
   `prev_hash` can still be checked. Its fields are those of `Checkpoint` in core.
4. **The signature is Ed25519, over the checkpoint's canonical JSON after a line that names the format.** The key belongs to the room, is made with the first
   checkpoint, and stays in the store. The export will hold the public key (KC-121). Core has the text to sign and the
   check, and one function that checks checkpoints and events together.
5. **The database allows deleting an event only up to the newest checkpoint.** A checkpoint has to name an event that is there, with its hash and the right
   count, and never changes. When the store opens, the first event has to follow the newest checkpoint.
6. **At most 10,000 events go in one transaction**, each with its own checkpoint, so requests are answered in between.
7. **Content is as old as its last change:** a task's last change, when a handoff was accepted or else sent, and when a nudge or
   a decision was written. Open tasks and open handoffs go too: the owner chose how long content is kept, and an exception would keep
   some of it for ever. Only the current goal always stays, as `RetentionSettings` in core has said since KC-003.
8. **An item may name one that is gone**, as in `supersedes` or `taskId`. The id stays, because clearing it would say that there was none. So the
   tables no longer enforce these two references. A new item still has to name one that exists (D-115, 3).
9. **What belongs to the activity goes with the events:** approvals that are over, counted calls, the newest decision of a call, the ids that clients
   reported, and ended leases, which go after 7 days at the latest (D-116, 4). An approval that can still be used stays.
   A prune first ends what has expired, as every change does. An approval is as old as its request, and a counted call as its UTC day,
   which has to be over the limit as a whole. The 7 days for ended leases hold with `until-deleted` too.
10. **One `retention.pruned` event says how much went.** Each transaction has its own.
    `itemsDeleted` counts content only, and `checkpointId` is `null` when only content went. When there is nothing to
    delete, or only what point 9 names, there is no event and no checkpoint. The event is the system's, on behalf of the first active owner.
11. **What is deleted is overwritten in the file** (`secure_delete`), and the write-ahead log is emptied afterwards. While something
    else reads the store, that waits for a later prune and isn't a failure. Migration 7 already overwrites what it moves.
12. **The stored settings are checked again before anything is deleted.** If they can't be read, nothing is deleted, and it counts as a failure
    (point 1). `null` days would otherwise mean everything, and a deletion can't be undone.
13. **Migration 7 rebuilds `decisions` and `handoffs` and replaces a trigger.** Brief §5 says that migrations only add. SQLite can't drop a reference
    from a table in any other way, and point 8 needs that. Every row is kept. The owner accepted this exception on 2026-12-28, for this migration only.

## Known limits

- **A clock that jumps ahead deletes for good.** The store's time never goes back (D-104), so one reading far in the future makes everything too old.
- **A copy of the file, such as a backup, keeps everything.** So may the drive itself, which koalacode can't change.
- **The checkpoint proves that this room's server made the cut**, not that the owner wanted it. Whoever can read the store can sign.
- **Members, sessions, sub-agents, tokens, invites and checkpoints stay.** They hold ids, names, roles, times and hashes, but no text that a member wrote to share.
- **Text that was overwritten before migration 7 may still be in the file**, in parts that SQLite no longer uses.
- **An idle room never gets quiet.** A `retention.pruned` event gets too old itself, and deleting it makes a new one and a checkpoint.
- **A client event that is sent again after its first copy was deleted is recorded again.**

## Considered

- Keeping open tasks and handoffs: simpler to live with, but the owner's number of days would not be true.
- Asking the owner before each deletion: nobody would answer every day, and old data would stay.
- Rewriting the log without the old events: every hash after them would change.
