# D-123: What the audit compares, and what it can say

- **Status:** Decided, 2026-12-28, by the Room lead (KC-122).

## Context

A member can switch off their hooks, edit by hand, or change files with a command whose effect nobody can name. `koala audit`
finds this afterwards, by comparing git history with the event log, leases and fences (brief §9). KC-122 is the pure
part. The CLI reads git and the log (KC-233).

## Decision

1. **The unit is one path in one commit.** A commit has its hash, its parents, when it was authored and committed, and the paths it changed.
   A rename counts as both paths. Merge commits are given without paths, unless the merge itself changed something.
2. **The names and emails in git are not taken in.** koalacode doesn't know which git author is which member, and won't guess.
3. **A change is `attributed` when an allowed `write` on that path, or on a folder above it, was decided within its window.** The window
   ends when the commit was made. It starts when the newest ancestor that changed the same path was authored, and is open when there is
   none. So one write doesn't explain every later change to a file, and a rebase doesn't break the link.
4. **A call that lies up to five minutes outside the window makes the change `unknown`, with the reason `clock`.** Git uses the member's clock and the log the
   server's, so nobody can tell whether the call belongs to this commit or to the one before or after. An agent often commits right after its last
   write, so counting that write for the next commit as well would hide a later edit by hand.
5. **A change is `offline` when no decision explains it, but a tool outcome that was synced later names the path.** Its time is `occurredAt`.
   The log doesn't say whether that call wrote or read, so this is weaker than `attributed`.
6. **A change is also `unknown` when the log or the history can't tell.** `missing-history`: a parent isn't in the list, and the call may belong to a commit
   that is missing. That holds for calls up to the time the commit with the missing parent was made, because a rebase keeps when it
   was authored and can put it on younger commits. `path-too-deep`: the path has more than 64 parts, which no event can name.
   `before-log`: the commit was authored before the log starts. The log starts with its first event, which
   is later than the room when old events were deleted.
7. **Every other change is `unattributed`.** It comes with what a person needs to judge it: how many allowed commands with unknown paths ran in the
   window, and whether the window began before the log did.
8. **`unattributed` and `offline` changes list the leases that covered the path**: everyone's that were held in the window for the first, and those
   held by another member at `occurredAt` for the second, each with its fence. A lease is held from the first event that names it until it is released, broken or expired.
   For `lease.expired` the end is `expiresAt`.
9. **The report never says who made an unattributed change**, or that someone did something wrong. A person who edits by hand looks the same as
   a member without hooks.
10. **The log has to be complete.** The caller reads it as an owner or operator and checks its chain first. For others, private events are missing,
    and their changes would look unattributed.

11. **Details.**
    - An explanation wins over `unknown`: a commit authored before the log, but made after a recorded write in its window, is `attributed`.
    - The slack also applies to the commands and leases that an unattributed change lists. Git cuts its times to whole seconds, so a window starts one second after
      the ancestor's time and ends 999 ms after the commit's.
    - A call inside the window wins over one outside it, also when that one is newer. It doesn't apply to where the log starts.
    - An empty log has no start, so every change is `unknown`.
    - A folder above the path counts for offline outcomes too, and so does a write that also touched something outside the repository.
    - An ancestor that says it was authored after the commit was made counts as authored at that moment.
    - Boundaries belong to both sides. Of two events with the same time, the later one in the log counts as newer.
    - A lease has one entry for each fence and holder it had in the window, in the order of the log. A pending lease is held by the member it is
      kept for. A release, a break or an expiry doesn't change the holder. When the log first names a lease as it ends, its holder is `unknown`,
      and it counts as held at that moment only. An `unknown` holder counts as another member.
    - At the moment of a takeover both holders count.
    - A lease that is past its time is still held until the log says that it ended, because the server extends leases on its own.
    - What can't be read is refused, a commit with its hash and the events as a whole. Skipping an event would make a change look unexplained.
      Of an event, the audit checks only what it uses. The codes `invalidCommit` and `invalidEvents` stay inside the program, so they are not in
      the API's error catalogue.
    - Parents that form a cycle can't come from git. The audit still ends, but windows there may start too early.
    - A path given twice in one commit is reported once. Two spellings that differ in case are two findings, but they are
      matched as one path, as leases are. A hash given twice is refused before its times are read.

## Known limits

- An unattributed change to a path that was also written with a decision in the same window is not found.
- **A change made by hand after an agent's last-minute write is `unknown`**, not `unattributed`: the log can't tell them apart.
- A write that was allowed and then failed still explains a change.
- When the window began before the log, leases that are not named again are missing too, not only writes.
- A squash or an amended ancestor can move a window, and then a change can be reported wrongly in either direction.
- **A member's clock that runs behind the server's can link a commit's last write to the next commit**, even when it is only seconds behind. The
  write then seems to come after the first commit, inside the window of the next one, which is reported as `attributed`. The first commit gets
  `clock`, unless an earlier write explains it. The slack isn't used on this side of the window: agents often write again within five minutes of a
  commit, and all those changes would be `unknown`.
- A clock that is wrong by more than five minutes can make a change wrong in either direction.

## Considered

- Any earlier write explains a change: then nothing is found in a file that an agent once edited.
- `unknown` whenever a command ran in the window: nearly every window has one, so the audit would find nothing.
- Asking git who the author is, and matching emails to members: it stores a private fact, and a wrong match accuses someone.
