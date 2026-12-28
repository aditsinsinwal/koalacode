# D-110: The store

- **Status:** Decided, 2026-12-26, by the Room lead (KC-110).

## Context

Brief §12 says to use `node:sqlite` if it is good enough, and otherwise one pinned dependency. Brief §5 says
that the store enforces its own invariants.

## Decision

1. **The store uses `node:sqlite`.** It needs no dependency and no native build. On Node 22.23.5 it has SQLite
   3.55.0 and everything we need: triggers, generated columns, partial indexes, strict tables and our own
   functions in triggers. Sealing and checking one event takes about 0.1 ms on a laptop, before the flush to the drive (point 14).
2. **One database file holds one room**, readable and writable only by the user who runs the server.
3. **An event is stored as its JSON text, once.** The columns used for filtering are generated from that text, so
   they can't differ from what was hashed. The text must be exactly what `JSON.stringify` writes. Otherwise it could
   name a key twice, and SQLite and JavaScript would read different values.
4. **Triggers guard the log.** An insert must follow the last hash, have the right hash of its own, and not be
   older than the last event. UPDATE and DELETE are refused.
5. **An insert that would replace an event is refused too.** SQLite's `INSERT OR REPLACE` deletes the old row
   without running DELETE triggers, unless a setting of the connection says otherwise.
6. **The last hash, time and fence are kept in a table of their own**, updated by triggers (D-103). When the
   store opens, it compares the hash, the time and the number of events with the last event.
7. **The current time never goes back.** Inside a transaction it is the clock's time or the last event's time,
   whichever is later (D-104). A clock that gives no valid time is an error, also when there is an event.
8. **Fences only go up, also after a lease has ended.** A new fence must be higher than every one before it.
9. **Each glob of a lease is a row with its key.** A unique partial index allows one live lease per key.
10. **Every change runs in one transaction that takes the write lock first.** Work that throws changes nothing.
    After the store has refused something, the transaction can't be saved any more, even if the caller catches the
    error.
11. **Migrations are numbered and only add,** except migration 7 ([D-121](D-121-retention.md), point 13). A file made by a newer version is refused and not touched.
    A file of another program is refused too. The store looks at a file through a read-only connection first.
12. **A broken invariant is a bug in the server, not an answer to a member.** The store throws an error with a
    code, and without SQL or stored text.
13. **Expired leases stay in the store until the server ends them.** It does that in the same transaction as the next
    change, before anything else, and adds a `lease.expired` event for each (KC-112).
14. **Every commit is flushed to the drive**, on macOS with `fullfsync`. After a power cut, a lost fence could be
    given out twice. On a laptop with macOS a commit takes about 3 ms with it, and 0.05 ms without.

## Known limits

- **Node calls `node:sqlite` experimental** and prints a warning. The command that starts the server turns off that
  one warning. Only `packages/server/src/store` imports the module, so it can be replaced.
- **The checks stop mistakes, not someone who can write to the file.** They could remove the triggers and build
  a new log. Comparing the last hash with a copy kept elsewhere shows that (D-103).
- **Pruning needs an exception to the DELETE trigger.** KC-120 adds it in a migration, only for events before a
  signed checkpoint.
- **The lists of roles, clients, channels and states are written out in the migration**, because its SQL may never
  change. A new value in core needs a new migration. A test compares the lists.
- **A refused file that uses a write-ahead log can get an empty `-wal` and a `-shm` file next to it.** SQLite makes
  them to read it. The file itself stays the same.

## Considered

- `better-sqlite3`: mature and fast, but a native dependency to build or download on every machine.
- Columns next to the JSON text, filled in by our code: they could differ from the hashed text.
- Setting `recursive_triggers` against `INSERT OR REPLACE`: it holds only for connections that set it.
