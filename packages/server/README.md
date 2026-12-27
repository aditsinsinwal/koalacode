# @koalacode/server

The room server and its dashboard (`dashboard/`). It never calls a model.

`src/store` keeps the room in one SQLite file, which checks its own rules
([D-110](../../docs/decisions/D-110-store.md)). Nothing else imports `node:sqlite`.

**Owned by the Room lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:room`.
