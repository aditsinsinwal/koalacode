# D-209: How `koala watch` reads the room and tells the person

- **Status:** Decided, by the Clients lead, 2026-12-28 (KC-243).

## Context

`koala watch` raises desktop notifications for approvals and handoffs addressed to the member
(brief §11, D-203). It must only tell a person. It must never start a model turn (brief §2.3), and
everything it shows is room text, which is untrusted.

## Decision

- **What it reads.** Only existing endpoints, and only `GET`: `GET /v1/status` on every read, and
  `GET /v1/handoffs?state=open&to=me` when the status counts open handoffs. It never marks
  anything read, accepts a handoff or decides an approval.
- **What is addressed to you.** A pending approval in the status that someone else asked for. The
  status already holds only those you asked for or may decide. Your own request counts only when
  you are the room's one active member and not a viewer, because then you decide it yourself. A
  handoff counts when its `to.memberId` is you, checked again on the client.
- **Nothing twice.** It keeps the ids it has shown for as long as it runs, up to 10,000. What is
  pending when it starts is shown once. A new run starts again, so it shows what is still pending.
  At most 5 notices are shown per read. The rest are counted in one more notice.
- **Polling.** Every 30 seconds by default. `--interval` takes 5 to 3,600 seconds. On
  `rateLimited` it waits `retryAfterSeconds` from the error, which the server also sends as
  `Retry-After`, and never less than the interval. Without a usable value it waits twice the
  interval, and never more than an hour. An unreachable room is retried with doubling waits, up
  to 5 minutes, well inside the 30 minutes a handoff's leases stay pending. It says once that the
  room cannot be reached, and once that it is reachable again. Any other refusal, such as
  `tokenInvalid`, ends the watch with that error.
- **Notifications.** `osascript` on macOS and `notify-send` on Linux, run with `spawn`, never a
  shell. The program is looked up only on absolute `PATH` entries, with `findProgram`, and run by
  its full path, so a file in the repository is never run by its name. Each call has a 5-second
  timeout. A timeout or the end of the watch sends `SIGKILL` to a running notifier. On Node 22,
  `execFile` uses that signal on timeout but ignores it on abort. The text goes to `osascript`
  as arguments to an `on run argv` script, and never into the script. Every title and body starts
  with koalacode's own words, such as `Asked by` or `From`, never with room text, so neither can be
  read as an option.
  `notify-send` gets `--` before its arguments and the body with `& < >` escaped, because many
  notification servers read the body as markup. Room text becomes one line without control,
  format, bidirectional or zero-width characters, and is cut short: a title at 64 characters, a
  name at 32, the room text at 120 and the whole body at 240.
- **Private handoffs show no text.** A notification can show on a locked screen, and its text is
  briefly in the notifier's process arguments. So a `private` handoff shows only who it is from and
  that it is private. A `shared` handoff shows up to 120 characters of what remains, which every
  member can already read. Approval notifications can also show a requested path on a locked screen.
- **Printing instead.** With `--print`, on another system, when the tool is missing or when it
  fails, the notice is printed to stdout. When the tool is missing, or the system has none, it says
  so once. With `--json` each printed notice is one line of JSON. Printed text has room tokens
  hidden, as all `koala` output does.
- **Agent sessions are refused**, as `people only` commands are: `roleDenied` with
  `reason: "person-only"`, in a Claude Code session and in a Codex shell alike. It is a loop that
  never ends on its own, which an agent should not start, and it is for a person.
- **Ctrl-C or SIGTERM** ends it with exit code 0 and `Stopped watching.`, and stops a notifier
  that is still running.

## Considered

- **Following `GET /v1/events` with `after`.** It is a true cursor, but a client starting fresh
  would have to read the whole log to reach its end, and pruned events give `notFound`.
- **Saving the seen ids between runs.** It would need a file of room ids on disk, and a new run
  showing what is still pending is useful.
- **Reading `Retry-After` from the header.** The client does not expose headers, and the contract
  puts the same value in the error's `retryAfterSeconds`.
