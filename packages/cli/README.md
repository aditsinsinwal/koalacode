# koalacode

The `koala` command, also installed as `koalacode`.

Commands include `koala help`, `koala --version`, `koala init`, `koala join`, `koala uninstall`,
`koala revoke`, `koala dashboard` and `koala settings retention`.
The full list of names is in [D-203](../../docs/decisions/D-203-cli-names.md).

## Creating a room

Start the server on this computer, then run `koala init` inside the repository. Enter the setup
code at the prompt. Other programs can see command-line flags, including `--setup-code`.
The wizard saves your owner connection and prints a link for each person you invite.
Share each link privately. It works once and expires after 72 hours.

For scripts, supply all six required flags. Run `koala help init` for the full list.

| Required flag  | Value                                                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `--server`     | The server's loopback URL on this computer                                                                                  |
| `--setup-code` | The one-time code from the server terminal                                                                                  |
| `--name`       | Room name                                                                                                                   |
| `--owner`      | Your member name                                                                                                            |
| `--members`    | Comma-separated names and roles, such as `sam:contributor,pat:operator`. Roles are owner, operator, contributor and viewer. |
| `--retention`  | Events first, then content, such as `30,until-deleted`. Choose each explicitly.                                             |

Retention offers 7, 30, 90, 180 or 365 days, a custom 1 to 3,650 days, or `until-deleted`.
Neither question has a default. The remaining flags have suggestions.

- `--fail-mode` takes `open-reads` (suggested), `closed` or `open`.
- `--protected-paths` takes comma-separated globs or `none`. The suggestions protect CI,
  lockfiles and `.koalacode/`.
- `--approval-policy` takes `suggested` or a JSON policy from [API v1](../../docs/api-v1.md).
- `--network local` produces links that work only on this computer. For other computers,
  pass the server's HTTPS address with `--network` (D-118). Plain HTTP is loopback-only.
  This sets the invite address and leaves the server configuration unchanged. If the server
  uses a private certificate authority, set `NODE_EXTRA_CA_CERTS` to the path of its PEM
  certificate bundle before starting the CLI on each computer that connects over HTTPS.

With `--json`, `tokenStore` identifies the owner token storage, `invites` lists each member's `name` and `link`, `notice` explains the link limits,
and `remaining` lists names still to invite. If an invitation fails, the command exits nonzero
and keeps the issued links in the result. In text mode, links go to stdout and recovery steps
go to stderr. In JSON, follow `next` in the same result. For example,
`koala init --resume --members pat:operator` uses the saved owner connection to add Pat.
If the name is taken, renewal requires a server that supports listing members and issuing
replacement invites. Only a pending invitation with the same role can be renewed. Repeat the original `--network` for remote links.

If the creation reply was lost, check whether the server created the room. If it did and you
have no owner sign-in, stop the server, preserve its store and restart with a fresh store.
Clear any incomplete local connection with `koala uninstall` and run `koala init` again.

## Joining a room

`koala join <invite-link>`, run inside your repository, shows what it will store, asks, and trades
the link for your room token. `--yes` answers the question. The link must be
`https://.../join#<code>`, or `http://` to this computer only. It works once.

It does not yet install anything in Claude Code or Codex, or run `koala doctor`, and says so in its
result. `koala uninstall` removes the token and room details for the repository. The empty config
folders stay.

## Watching for approvals and handoffs

`koala watch` shows a desktop notification for each approval and handoff addressed to you: an
approval someone else asked for that you may decide, and an open handoff to you. It uses
`osascript` on macOS and `notify-send` on Linux. With `--print`, on other systems, or when the tool
is missing or fails, it prints each notice instead, and says once when the tool is missing. Press
Ctrl-C to stop, or send SIGTERM. It exits with code 0.

- It reads the room every 30 seconds. `--interval <seconds>` takes 5 to 3,600. When the room asks
  it to slow down, it waits as long as the room says, up to an hour. When the room cannot be
  reached, it tries again after doubling waits of at most 5 minutes, and says when it is back.
- Each item is shown once while it runs. What is waiting when it starts is shown once too.
- It only reads. It never decides, accepts or marks anything, and never starts an agent turn.
- Room text is cut short and stripped of control characters, and never passes through a shell.
  The notifier is found only on absolute `PATH` entries, never in the current folder.
- A private handoff shows only who it is from, never its text, because a notification can show on
  a locked screen.
- It refuses to run in an agent session.

The choices are in [D-209](../../docs/decisions/D-209-koala-watch.md).

## Signing in to the dashboard

`koala dashboard`, run in your own terminal inside the repository, prints a link such as
`https://room.example/dashboard/sign-in?code=...` and a notice. Open the link in your browser and
press the button. The link signs the browser in as you. It works once and ends after 5 minutes, so
never share it or paste it into a chat or an agent. Every role can get one. An agent's shell is
refused, so the link never reaches a transcript. koala only prints the link: it never opens a
browser, because another program's arguments can be read by anyone on the computer.

With `--json`, the result is `{ "link", "expiresAt", "notice" }`. The link is the only output that
shows a dashboard code. Everything else koala prints hides one as `dash_[redacted]`, while names
such as `src/dash_board` stay as they are. The request needs a room server with API version 1.3 or
later. An older one is reported as too old. Every other request still sends 1.0.

## Revoking a member's token

When a member's token is lost or exposed, an owner runs `koala revoke <member>` in their own
terminal, with the member's name or id. It names the member and asks first; `--yes` answers, and is
required with `--json` or without a terminal. It cancels every token and unused invite link of that
member, then prints a new single-use invite link for the same member and says what was revoked,
from the room's `tokensRevoked`. The member runs `koala uninstall`, then `koala join` with the new
link. `--network` works as it does for `koala init`.

- Agent shells are refused, as for `koala init`. Only owners may revoke, and not their own token.
  A sole owner first adds another with `koala init --resume --members <new-name>:owner`.
- An id is matched first, then an exact name. Two members with the same name are refused: use the
  id. A member name that is not a valid member name is never printed, and nothing changes.
- With `--json`, the result is the same shape as `koala init`'s, plus `revoked`: the `memberId`,
  `name` and `tokensRevoked` (`null` when the room did not give a count).
- If the revoke answer is lost, the error says the outcome is unknown. If the invite fails after
  the revoke, its `params` include `revoked: true` and the `memberId`. Either way `next` gives the
  command to run again, with the same `--network`. Running it again is safe.

## How long the room keeps data

`koala settings retention`, run by an owner in their own terminal, shows how long the room keeps
events (activity) and content (decisions, tasks, handoffs and nudges). `--events` and `--content`
change one or both. Each takes a number of days from 1 to 3,650, such as 7, 30, 90, 180 or 365, or
`until-deleted` ("until I delete it"). A value that is not one of these is refused before anything
is sent. The kind that is not given keeps its value.

Keeping data for less time deletes it for good. The server deletes what is older when it starts and
once a day, open tasks and open handoffs included. Only the current goal always stays. Nobody can
bring it back, except from a backup ([privacy](../../docs/privacy.md#how-long-it-is-kept)).

- A time is shorter when either kind would be kept for fewer days, and any number of days is
  shorter than `until-deleted`, as on the dashboard's settings page. A shorter time is asked first,
  showing what is kept now and after. `--yes` answers, and is required with `--json` or without a
  terminal: without it the command is refused with exit code 2 and nothing changes. A longer time
  is saved without asking.
- Only owners may see or change it, because `GET /v1/settings` is for owners. Anyone else gets the
  room's `roleDenied` with exit code 1. Agent shells are refused, as for `koala revoke`.
- With `--json`, showing prints `{ "retention" }`. A change prints `{ "changed", "retention",
  "before" }`, with `before` left out when nothing changed. `retention` has `events` and `content`,
  each `{ "keep": "days", "days" }` or `{ "keep": "until-deleted" }`, as in
  [API v1](../../docs/api-v1.md).

## Output

- Every command takes `--json`. The result, or the error, is one line of JSON on stdout.
- Without `--json`, results go to stdout and errors go to stderr: a sentence, then what to do next.
- A JSON error is `{ "code", "params", "message", "next" }`. Codes from the room are listed in
  [api-v1](../../docs/api-v1.md). The command adds its own: `usage`, `internal`, `notConnected`,
  `notARepository`, `gitUnavailable`, `configDirUnusable`, `configInRepository`, `configInvalid`,
  `tokenMissing`, `tokenFileExposed`, `keychainUnavailable`, `tokenStoreFailed`, `sessionUnusable`,
  `agentShell` and `invalidInput`.
- Every question can also be answered by a flag. Without a terminal, or with `--json`, a missing
  answer is a usage error that names the flag.

## Exit codes

| Code | Meaning                                                              |
| ---- | -------------------------------------------------------------------- |
| 0    | It worked.                                                           |
| 1    | The room, or koalacode itself, refused.                              |
| 2    | The command was not typed correctly, or an answer was missing.       |
| 3    | The room server cannot be reached.                                   |
| 4    | This computer or folder is not set up, or needs joining or updating. |
| 5    | koalacode failed. This is a bug.                                     |

## What is stored

- The room a repository belongs to is in `$XDG_CONFIG_HOME/koalacode`, or `~/.config/koalacode`. It
  is keyed by the repository's git common directory, so its worktrees share it. A config directory
  inside any git repository is refused.
- The token is in the macOS keychain (`security`) or the Linux secret service (`secret-tool`), under
  the service name `koalacode`. If there is none, or it does not work, the token is in a file with
  mode `0600` in a directory with mode `0700`. `saveConnection` says which, so the person can be
  told.

## Agent sessions

Inside Claude Code (`CLAUDE_CODE_SESSION_ID`) requests must carry `Koala-Session`. If the id is
missing or unusable there, commands that talk to the room refuse. In a Codex shell
(`CODEX_THREAD_ID` or `CODEX_SESSION_ID`, an unverified lead) they always refuse. `init`, `join`,
`uninstall`, `revoke`, `watch`, `dashboard` and `settings` refuse in any agent session. This guards
against mistakes and is not a security boundary.

**Owned by the Clients lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:clients`.
