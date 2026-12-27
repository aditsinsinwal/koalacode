# D-104: How contested claims are decided

- **Status:** Decided, 2026-12-26, by the Room lead (KC-103).

## Context

The contract says that overlapping leases conflict, that a claim is all or nothing, and that a stale
fence is refused. It leaves some cases open. Each one could let two agents edit the same file, or
block someone for no reason.

## Decision

1. **Paths that differ only in case or in Unicode form are the same path.** macOS and Windows usually
   store them as one file. On Linux this can refuse two claims that would not have clashed. That is the
   safer mistake.
2. **`src/**` also covers `src` itself**, so deleting the whole folder needs the same lease as editing in
   it.
3. **A write to a folder conflicts with a lease below it.** The server can't tell a folder from a file, so
   it compares the path with the leading parts of each glob that have no `*`. Writing `src` conflicts
   with someone's `src/api/**`, but not with their `**/*.md`. `koala audit` finds what this misses.
4. **A claim never shortens what you hold.** Renewing, taking over and accepting keep the later of the two
   end times.
5. **Claiming only some globs of a lease you hold moves those globs to the new lease.** The old lease
   keeps the rest and its fence, and ends when nothing is left. So each glob is in one live lease, as
   brief §5 requires. Accepting a handoff does the same.
6. **A lease that is pending for you never blocks you.** Claiming exactly its globs takes it over. It
   blocks every new claim by others. A lease that already exists is blocked only by a pending one that
   was granted later. Otherwise two leases could block each other: Sam keeps `src/**` pending, his session
   claims `src/a.ts`, and he hands that to Ana. Ana can now accept it and write.
7. **A claim from the CLI stays pending for 30 minutes**, or for as many minutes as the person asks for.
8. **A stale fence matters only when nothing else covers the path.** A leftover proof does not block a
   write that a current lease allows. When the server no longer knows the lease, it counts as stale for
   every path that is not covered.
9. **When several leases conflict, the one with the lowest fence is reported**, so the answer is always the
   same.
10. **The current time and new ids are arguments.** Core has no clock and no randomness. A time that is not
    valid is refused.
11. **When several pending leases match a claim, the newest is taken over** and the others end. Taking an older
    one could be blocked by a pending lease in between.
12. **Handing off a lease also hands off the session's live leases that overlap it.** When a
    person hands off, that goes for all their sessions. While the sender still
    held `src/**`, the recipient could never accept `src/api/**`. The sender can claim the rest again.

## Known limits

- **A pending lease can still block others until it ends.** That is 30 minutes, or as long as the person asked
  for. For example, someone claims `src/**` and then `src/a.ts` for 8 hours from the CLI, and hands off only
  the first. The second still blocks. Everyone gets a clear refusal, and an owner or operator can break it.
- **Each handoff starts the 30 minutes again.** Two people who keep handing a lease back and forth keep it
  pending. Each handoff needs a person's confirmation.
- **The server must not let time go back** (for the store in M3). A lease that expired would count again. The
  store ends expired leases in the same transaction as the next change.
- **Many very long globs still take a moment to compare.** Since KC-124 parts are compared as whole texts,
  not character by character, and a path or glob has at most 64 parts. Measured on an Apple M5 laptop, busy
  with other work, with paths and globs of up to 1,024 characters. The first shape is one `*`, a long run of
  `ß` (which counts as `SS`) and an ending that is missing from the other side. It was the slowest before. The
  second is `**/` and 31 parts of `*a*a*a…`, against 63 parts of `aaa…`. It is the slowest found now.

  | Work                                             | First shape, before | First shape, now | Second shape, now |
  | ------------------------------------------------ | ------------------- | ---------------- | ----------------- |
  | Writing to 120 paths, with one lease of 16 globs | 74 s                | 7 ms             | 0.5 s             |
  | Claiming 4 globs, against one lease of 16 globs  | 0.8 s               | 1 ms             | 19 ms             |
  | Claiming 50 globs, against one lease of 50 globs | about 40 s          | 7 ms             | 0.9 s             |

  Each further lease adds as much. The limits on a claim as a whole come with KC-113.

## Considered

- Exact, case-sensitive paths: two agents on macOS could edit one file through two spellings.
- Treating every written path as a folder: `**/*.md` would then conflict with every write.
- Refusing a claim that partly overlaps your own lease: an agent would have to release files first, and
  someone else could take them in between.
- Refusing to hand off part of a wider lease: the agent would have to release and claim again first, and
  someone else could take the files in between.
