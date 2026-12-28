# @koalacode/server

The room server and its dashboard (`src/dashboard/`). It never calls a model.

`src/store` keeps the room in one SQLite file, which checks its own rules
([D-110](../../docs/decisions/D-110-store.md)). Nothing else imports `node:sqlite`.

`startServer` in `src/server.ts` runs the HTTP API ([D-111](../../docs/decisions/D-111-access.md)).
`src/checks.ts` holds every check on a request, in order, and runs before any handler.

`src/dashboard` serves the pages under `/dashboard` ([D-124](../../docs/decisions/D-124-dashboard.md),
[D-125](../../docs/decisions/D-125-dashboard-pages.md),
[D-127](../../docs/decisions/D-127-dashboard-settings.md)). They have no
JavaScript. A page gets its data only through `Checks.ask`, which runs the API's own checks and handlers as the
member who is signed in. `html` in `src/dashboard/html.ts` escapes every value, so build all HTML with it.

## Start it

`npm run server` starts the server on this computer, at port 5625, until you press Ctrl+C
([D-118](../../docs/decisions/D-118-starting-the-server.md)). While there is no room, it shows the setup
code that `koala init` needs. Outside a terminal it shows the code only with `--show-setup-code`.

The room is in `koalacode/room.sqlite` in your data folder: `$XDG_DATA_HOME`, or `~/.local/share`.
Options go after `--`, as in `npm run server -- --port 5700`:

- `--port <number>`: another port.
- `--file <path>`: another file. npm runs the server in the top folder of the repository, so use a full
  path here and for the certificate.
- `--log`: a line for each request, without who sent it.

Members on other computers reach the room over HTTPS. That takes a certificate, such as one that
`tailscale cert` makes, and all four of these options:

```sh
npm run server -- --host 192.0.2.7 --name den.example \
  --tls-cert /path/to/den.crt --tls-key /path/to/den.key
```

- `--host`: this computer's address in the network that the members use.
- `--name`: the name in the certificate that members use. It can be repeated.
- `--tls-cert` and `--tls-key`: the certificate and its key, as PEM files. The key has no password. A new
  certificate counts after a restart.

The tools on this computer keep using `http://127.0.0.1`, at the same port. The setup code works only
there. A proxy on this computer isn't supported.

## Change it

To add an endpoint of the contract:

1. Write its handler in `src/routes/`. It gets the checked request, with who is acting, and the
   transaction. `tx.now` is the clock. It returns the response, or throws with `refuse`.
2. Add a line to `src/routes/index.ts`: `read` for a handler that only reads, `write` for one that
   changes something. Before a `write` handler, `src/expiry.ts` ends the leases and approvals that ran
   out ([D-112](../../docs/decisions/D-112-decide-and-events.md)).
   `allowEnded` lets a session that has ended call it. `ignoreSession` leaves the session headers unread
   ([D-114](../../docs/decisions/D-114-sessions.md)).

`record` in `src/record.ts` writes an event for the one who is acting, on the channel of their session.
A handler that reads the log uses `isVisible`, `findVisible` or `visibleEvents` from the same file. `src/rules.ts` has what
handlers share ([D-113](../../docs/decisions/D-113-leases-and-approvals.md)). `actorOf` finds who acts,
and `asSession` records as a session, whoever sent the request.

`src/prune.ts` deletes what is older than the owner wants, when the server starts and then once on each UTC day
([D-121](../../docs/decisions/D-121-retention.md)). A new table with something that a member wrote needs a
line in `src/store/old-data.ts`.

**Owned by the Room lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:room`.
