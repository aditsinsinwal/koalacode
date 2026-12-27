# @koalacode/server

The room server and its dashboard (`dashboard/`). It never calls a model.

`src/store` keeps the room in one SQLite file, which checks its own rules
([D-110](../../docs/decisions/D-110-store.md)). Nothing else imports `node:sqlite`.

`startServer` in `src/server.ts` runs the HTTP API ([D-111](../../docs/decisions/D-111-access.md)).
`src/checks.ts` holds every check on a request, in order, and runs before any handler.

To add an endpoint of the contract:

1. Write its handler in `src/routes/`. It gets the checked request, with who is acting, and the
   transaction. `tx.now` is the clock. It returns the response, or throws with `refuse`.
2. Add a line to `src/routes/index.ts`: `read` for a handler that only reads, `write` for one that
   changes something. Before a `write` handler, `src/expiry.ts` ends the leases and approvals that ran
   out ([D-112](../../docs/decisions/D-112-decide-and-events.md)).
   `allowEnded` lets a session that has ended call it. `ignoreSession` leaves the session headers unread
   ([D-114](../../docs/decisions/D-114-sessions.md)).

`record` in `src/record.ts` writes an event for the one who is acting, on the channel of their session.
A handler that reads the log uses `isVisible`, `findVisible` or `newestVisible` from the same file. `src/rules.ts` has what
handlers share ([D-113](../../docs/decisions/D-113-leases-and-approvals.md)). `actorOf` finds who acts,
and `asSession` records as a session, whoever sent the request.

**Owned by the Room lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:room`.
