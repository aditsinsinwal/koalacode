# D-209: How `koala watch` reads the room and tells the person

- **Status:** Proposed, by the Clients lane (KC-243). The Clients lead has not decided it yet.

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
  interval. An unreachable room is retried with doubling waits, up to an hour. Any other refusal,
  such as `tokenInvalid`, ends the watch with that error.
- **Notifications.** `osascript` on macOS and `notify-send` on Linux, run with `execFile`, never a
  shell. The text goes to `osascript` as arguments to an `on run argv` script, and never into the
  script. Both arguments start with koalacode's own words, so neither can be read as an option.
  `notify-send` gets `--` before its arguments and the body with `& < >` escaped, because many
  notification servers read the body as markup. Room text becomes one line without control,
  format, bidirectional or zero-width characters, and is cut short: a title at 64 characters, a
  name at 32, the room text at 120 and the whole body at 240.
- **Printing instead.** With `--print`, on another system, when the tool is missing or when it
  fails, the notice is printed to stdout. With `--json` each printed notice is one line of JSON.
- **Agent sessions are refused**, as `people only` commands are: `roleDenied` with
  `reason: "person-only"`, and `agentShell` in a Codex shell. It is a loop that never ends on its
  own, which an agent should not start, and it is for a person.
- **Ctrl-C** ends it with exit code 0 and `Stopped watching.`

## Considered

- **Following `GET /v1/events` with `after`.** It is a true cursor, but a client starting fresh
  would have to read the whole log to reach its end, and pruned events give `notFound`.
- **Saving the seen ids between runs.** It would need a file of room ids on disk, and a new run
  showing what is still pending is useful.
- **Reading `Retry-After` from the header.** The client does not expose headers, and the contract
  puts the same value in the error's `retryAfterSeconds`.
