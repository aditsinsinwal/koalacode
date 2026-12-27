# D-110: The store

- **Status:** Decided, 2026-12-26, by the Room lead (KC-110).

## Context

Brief §12 says to use `node:sqlite` if it is good enough, and otherwise one pinned dependency. Brief §5 says
that the store enforces its own invariants.

## Decision

1. **The store uses `node:sqlite`.** It needs no dependency and no native build. On Node 22.23.5 it has SQLite
   3.55.0 and everything we need: triggers, generated columns, partial indexes, strict tables and our own
   functions in triggers. Sealing, checking and committing one event took about 0.1 ms on a laptop.
2. **One database file holds one room**, readable and writable only by the user who runs the server.
3. **An event is stored as its JSON text, once.** The columns used for filtering are generated from that text, so
   they can't differ from what was hashed.
4. **Triggers guard the log.** An insert must follow the last hash, have the right hash of its own, and not be
   older than the last event. UPDATE and DELETE are refused.
5. **An insert that would replace an event is refused too.** SQLite's `INSERT OR REPLACE` deletes the old row
   without running DELETE triggers, unless a setting of the connection says otherwise.
6. **The last hash, time and fence are kept in a table of their own**, updated by triggers (D-103). When the
   store opens, it compares them with the last event.
7. **The current time never goes back.** Inside a transaction it is the clock's time or the last event's time,
   whichever is later (D-104).
8. **Fences only go up, also after a lease has ended.** A new fence must be higher than every one before it.
9. **Each glob of a lease is a row with its key.** A unique partial index allows one live lease per key.
10. **Every change runs in one transaction that takes the write lock first.** Work that throws changes nothing.
11. **Migrations are numbered and only add.** A file made by a newer version is refused and not touched.
12. **A broken invariant is a bug in the server, not an answer to a member.** The store throws an error with a
    code, and without SQL or stored text.

## Known limits

- **Node calls `node:sqlite` experimental** and prints a warning. The command that starts the server turns off that
  one warning. Only `packages/server/src/store` imports the module, so it can be replaced.
- **The checks stop mistakes, not someone who can write to the file.** They could remove the triggers and build
  a new log. Comparing the last hash with a copy kept elsewhere shows that (D-103).
- **Pruning needs an exception to the DELETE trigger.** KC-120 adds it in a migration, only for events before a
  signed checkpoint.

## Considered

- `better-sqlite3`: mature and fast, but a native dependency to build or download on every machine.
- Columns next to the JSON text, filled in by our code: they could differ from the hashed text.
- Setting `recursive_triggers` against `INSERT OR REPLACE`: it holds only for connections that set it.
