# D-130: Exporting the room, and forgetting a member

- **Status:** Decided, 2026-12-28, by the Room lead (KC-121).

## Context

The contract has `GET /v1/export` and `POST /v1/members/{id}/forget` since KC-003. Open are what counts as written by a member,
what happens to the rest that names them, and what the export says in a room without checkpoints.

## Decision

1. **What a member wrote is every item made on their behalf**, by them or by their agent: decisions, tasks, handoffs, nudges and the current goal.
   Done, accepted and read ones go too. Whoever a task is assigned to, or a handoff is for, makes no difference.
2. **What others wrote stays**, also when it is for the member. It is not theirs to take away. If the member replaced someone else's decision,
   theirs keeps its id, time and `supersedes`, and says only that it was deleted. Without it, the old decision would count again in every brief.
   Until someone replaces it, that note is the current decision, so the team sees that one is missing.
3. **The member's row stays, with the state `forgotten`.** The log and items of others name the id. The name becomes `forgotten-` and the lowest free
   number. The role, caps and time of joining stay, as the contract's example shows. The old name is free again.
4. **It does all that a revoke does first, with the same events**, `member.revoked` included. So a reader of the log who
   doesn't know `member.forgotten` still sees that the access ended. `member.forgotten` comes last and says how many items went.
5. **An owner can forget themselves only while another owner can still get in** (D-111). Someone who never joined can be forgotten.
   Forgetting twice is `notFound`, like every change to a forgotten member (D-117, 6).
6. **The text is overwritten in the file before the answer is sent**, and the write-ahead log is emptied (D-121, 11). If something else reads the store at
   that moment, the next prune does it. The answer is a success either way, because the items are gone from the room.
7. **The export is read in one transaction**, so all of it is from one moment. Every list is oldest first. Approvals and claims that ran out are shown as
   the other endpoints show them.
8. **`checkpointPublicKey` is `null` until there is a checkpoint** (contract 1.6), as `verifyLog` takes it. A read doesn't make a key. No server has answered this
   endpoint before, so no client relies on the old type.
9. **An export leaves no event.** Reads never do.

## Known limits

- **A change that a member made to someone else's task stays**, because a task doesn't say who changed it last.
- **The log keeps the member's id, file paths and times** until the events are pruned. It has no text that they wrote.
- **A handoff to a forgotten member stays open.** Nobody else can accept it. It goes with the content's retention.
- **The whole export is made in memory**, and the server answers nothing else meanwhile. A very large room takes a while.
- **It can't be undone**, and copies such as backups and earlier exports keep everything.

## Considered

- Deleting the replaced decision too: someone else wrote it.
- Letting it count again: agents would follow what the team has given up.
- Deleting the member's row: the log would name an id that nobody knows, and the database refuses it.
- Taking the member's name out of texts by others: the server would change what people wrote, and miss other spellings.
- Making the key for the first export: a request that only reads would write.
