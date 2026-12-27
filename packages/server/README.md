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
   changes something.

`record` in `src/record.ts` writes an event for the one who is acting.

**Owned by the Room lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:room`.
