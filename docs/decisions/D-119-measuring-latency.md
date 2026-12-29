# D-119: How the waiting time of hooks is measured

- **Status:** Decided, 2026-12-27, by the Room lead (KC-115).

## Context

Brief §8 sets targets for two hooks and wants them measured in CI with a loopback server. KM-07 in `docs/metrics.md`
measures from the start of the hook's command to its exit. The size of the room and the number of runs are open.

## Decision

1. **`scripts/kc bench` runs the real hook commands** of both adapters against a real server on 127.0.0.1, one at a time, each
   with a temporary home folder and a token in a file. Claude Code and Codex are never started.
2. **Two rooms.** A small one has 2 people and 200 events. A full one has 10 members, 200 leases, 500 approvals, 20,000 events,
   200 decisions, 200 tasks and 50 handoffs. The targets count for both.
3. **200 runs for each hook, client and room**, after 5 that don't count. Percentiles use the nearest rank. The first run
   in CI had 40, where three slow runs decide p95. It gave 83 to 118 ms for the median of `PreToolUse`, and a p95 of 94 to 284 ms.
4. **A hook that misses its target is measured again, up to three rounds.** It fails only when it misses in all of them. A slow
   hook is slow in each round, and a busy computer usually isn't busy in each. The table shows p95 of every round that missed.
   An error or a missing sample is never measured again. CI showed why: with 200 runs, one of its Macs gave 162 ms for one
   hook and 118 to 149 ms for the others, while Ubuntu gave 104 to 117 ms for all.
   **The next round starts only after everything else was measured** (KC-154), in a new room of the same size. At first the rounds
   followed one another within a minute, so one busy spell could cover all three. That happened on #147, which doesn't touch the
   hooks: the first hook gave 263, 172 and 165 ms, and the same hook in the full room, about a minute later, 93 ms.
5. **Every answer is checked.** A run that crashed, or whose answer is wrong or missing, is an error and not a sample, and one error
   fails the bench. A hook that gave up on the room after 800 ms is an error too, as KM-07 says since KC-290: `PreToolUse` lacks the
   room's permission, and `SessionStart` gives no brief. A run that doesn't count is not checked. With too few samples the value is
   `unknown`, which fails too.
6. **The server's own time is shown next to it**, for a decision, a claim, the start of a session, the brief and the status, and for
   the dearest claim that was found: as many characters of globs as a claim may have, against another member who holds as many as the limits
   allow (D-120). These have no target.
7. **It is the check `latency`**, the last one of `scripts/kc verify`, so nothing else of it runs at the same time. `--fast` leaves it
   out. The figures are printed when it passes too.
8. **On macOS a missed target is reported and doesn't fail the check, for now** (KC-156). The table still shows the row as failed,
   and an error or a missing sample still fails. Ubuntu keeps failing at 150 ms. CI's Macs gave a median of 92 to 130 ms and a p95 of 133 to
   193 ms on `b8b8fc3`, in two attempts, so the check stopped every merge. This ends when the hooks are fast enough there.
9. **Every figure is labelled "loopback".** A figure for a LAN needs two computers and stays `unknown`.
10. **The bench says what the server did during a failed run, and during the slowest run of each hook** (KC-159): when it was, how long
    the server's process was busy, and how much processor time it used. Busy without processor time is waiting, for example for the
    disk. Not busy means that the time went into the hook. A hook gave up after 800 ms on `49e3343` (macOS) and on `45ed8b1`
    (Ubuntu), while nearly every other run was fast, and the figures couldn't say why. This changes no result.
11. **It also says how long the store's commits took in such a run** (KC-161), because SQLite waits for the disk there. The bench catches
    the calls in its own process, so the server's code isn't changed for it. Three rows without a target show what the computer needs by
    itself: the `git` command that every hook starts, and one small write with the store's settings, with and without `fullfsync`. On
    `35df906` (macOS) the server waited for 472 of the 558 ms of one run, which looks like the disk. This changes no limit and no setting.

## Known limits

- The keychain isn't used, so its time is missing. The adapters give it at most 2 seconds.
- A busy computer gives higher figures. The rounds help only when it is busy for a short time.
- The dearest claim is only the slowest shape that was tried. There may be a worse one.
- `PreToolUse` missed its target when this was first written, at about 240 ms (#63). Since then the hooks start from one generated file (D-128). The figures of CI are on #143.

## Considered

- `continue-on-error` for the job on macOS: it would also hide a hook that crashes or answers wrongly.
- A higher target on macOS: the brief has one target, and people on a Mac wait just as long.
- Calling the adapters in one process: it would leave out the start of the hook, which is most of the wait.
- Comparing with earlier runs: runners in CI differ too much from one another.
