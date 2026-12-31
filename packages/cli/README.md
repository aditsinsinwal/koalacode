# koalacode

The `koala` command, also installed as `koalacode`.

`koala help` lists every command, and `koala help <command>` explains one. `koala --version` prints
the version. The commands are:

- **Setup:** `init`, `join`, `connect`, `uninstall` and `doctor`.
- **The room:** `status`, `brief`, `goal`, `decisions` and `tasks`.
- **Work:** `task`, which starts and finishes a task in its own worktree, and `claim` and `release`.
- **People:** `approve`, `deny`, `handoff`, `nudge` and `watch`.
- **Owners:** `revoke`, `export`, `forget` and `settings retention`. `dashboard` is for every member.

The full list of names is in [D-203](../../docs/decisions/D-203-cli-names.md).

## Creating a room

Start the server on this computer, then run `koala init` inside the repository. Enter the setup
code at the prompt. Other programs can see command-line flags, including `--setup-code`.
The wizard saves your owner connection and prints a link for each person you invite.
Share each link privately. It works once and expires after 72 hours.

For scripts, supply all six required flags. Run `koala help init` for the full list.

| Required flag  | Value                                                                                                                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--server`     | The server's loopback URL on this computer                                                                                                                                                                                            |
| `--setup-code` | The one-time code from the server terminal                                                                                                                                                                                            |
| `--name`       | Room name                                                                                                                                                                                                                             |
| `--owner`      | Your member name                                                                                                                                                                                                                      |
| `--members`    | Comma-separated names and roles, such as `sam:contributor,pat:operator`. Roles are owner, operator, contributor and viewer. An empty list starts the room with just the owner. Add people later with `koala init --resume --members`. |
| `--retention`  | Events first, then content, such as `30,until-deleted`. Choose each explicitly.                                                                                                                                                       |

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
  `NODE_TLS_REJECT_UNAUTHORIZED=0` does not turn the certificate check off.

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

`koala join`, run inside your repository at a terminal, asks for the invite link without showing
it, so the link stays out of the shell history and the process list. `koala join <invite-link>`
also works, and is the only way without a terminal. It shows what it will store, asks, and trades
the link for your room token. `--yes` answers the question. The link must be
`https://.../join#<code>`, or `http://` to this computer only. It works once.

Then, when Claude Code is on `PATH`, it offers to connect it, as `koala connect claude-code` does,
and asks again. When Codex is on `PATH`, it offers to set Codex up for this project, as
`koala connect codex` does, and asks again. `--connect` answers both questions; `--yes` answers
only the first. If the join works but a connect step fails, it still exits with 0, because the
invite link is spent, and reports the step as `failed` with its reason, in `--json` too
([D-212](../../docs/decisions/D-212-join-connect-exit-code.md)). It does not run `koala doctor`,
and says so in its result.

`koala uninstall` asks before removing the token, room details and hook state for this repository
and its linked worktrees. Hook state remains for worktrees you already removed with
`git worktree remove`. Both clients lose the room salt, session IDs, the hash of the server URL
and token, and queued unsent events. Other repositories keep their state. Empty config folders
and installed integrations stay. Follow the undo steps from `koala connect` to remove integrations.
Your membership stays active on the server until an owner runs `koala revoke`.

## Connecting Claude Code

`koala connect claude-code`, run in your own terminal, installs the koalacode plugin in Claude Code
for your user, so every new Claude Code session loads it. It needs Claude Code 2.1.295 or later. It
changes Claude Code only through Claude Code's own commands, run without a shell, and never opens
Claude Code's settings or login files. In order, it runs:

1. `claude --version`, `claude plugin marketplace list --json` and `claude plugin list --json`.
2. `claude plugin marketplace add <checkout>/packages/adapter-claude-code --scope user --json`,
   only when the `koalacode` marketplace is not there yet. The marketplace is a folder in this
   checkout, so Claude Code loads the plugin from the checkout instead of copying it.
3. `claude plugin install koala@koalacode --scope user --json`, only when the plugin is not installed
   for your user yet.
4. `claude plugin list --json` again, to say where Claude Code loads the plugin from.

- It lists the commands and asks first. `--yes` answers. `--dry-run` prints the commands and runs
  none of them. Running it again changes nothing.
- It says what it ran, or why it stopped: Claude Code is missing (`clientNotFound`), too old
  (`clientTooOld`) or a command failed (`clientFailed`, with Claude Code's own message), another
  marketplace is already called `koalacode` (`marketplaceTaken`), or this checkout's plugin is
  missing (`pluginMissing`). These exit with code 4, except a command that failed while changing
  something, which exits with 1.
- Then start a new Claude Code session, or run `/reload-plugins` in an open one, and check `/hooks`.
  Keep the checkout where it is and run `npm ci` in it after each pull.
- To undo it: `claude plugin uninstall koala@koalacode --scope user`, then
  `claude plugin marketplace remove koalacode`.
- `koala doctor` checks that the plugin is on and loads from this checkout, and warns when Claude
  Code loads an older copy of it.
- It refuses to run in an agent session.

The choices are in [D-210](../../docs/decisions/D-210-connect-claude-code.md).

## Setting up Codex for a project

`koala connect codex`, run in your own terminal inside the project, does the file steps of the
[Codex quick start](../../docs/quickstart-codex.md) for this project only. It writes two files, from
the templates in `packages/adapter-codex/templates`, and nothing else:

1. `<project>/.codex/hooks.json`: the ten `koalacode-codex-hook` hooks.
2. `<project>/.codex/config.toml`: the `koalacode` MCP server, with its five tools that ask first,
   in a block at the end from `# koalacode begin` to `# koalacode end`.

It does not change Codex settings such as `approvals_reviewer` or `approval_policy`: those stay
steps for you, printed with every result.

- It shows what it will write and where, and asks first. `--yes` answers. Without a terminal and
  without `--yes` it changes nothing. `--dry-run` prints what it would write and changes nothing.
  Running it again changes nothing.
- It adds to files that are already there and keeps every entry in them, in the same order. In
  `hooks.json` it adds koalacode's hook at the end of each event's list, and rewrites the file as
  two-space JSON when it was formatted another way, which it says first. A file koala cannot merge
  with certainty stays as it is, byte for byte, and koala prints the lines to add by hand: a file
  that is not UTF-8 or starts with a byte order mark, JSON that does not parse or would not come
  back the same, a `koalacode-codex-hook` hook that differs from koala's, or a config that already
  names `koalacode` differently, sets `mcp_servers` as a key, or has a value over several lines.
  It reads TOML line by line, with no TOML parser.
- It refuses, before it reads anything in the folder, when the project's `.codex` is Codex's own
  folder (`CODEX_HOME`, and `~/.codex` whether or not `CODEX_HOME` is set), compared by real
  path, or when the repository is your home folder, as with dotfiles kept in git (`codexHome`). It also refuses a `.codex` that is a link or
  not a folder, and a target that is a link or not a file (`unsafePath`). It needs `codex`,
  `koalacode-codex-hook` and `koalacode-mcp` on `PATH` (`clientNotFound`, `adapterNotOnPath`), this
  checkout's templates (`templateMissing`), and files it can read (`readFailed`). These exit with
  code 4. A file that could not be written, or changed while it asked, exits with 1 (`writeFailed`).
  A file left for you to edit exits with 4 after writing the other.
- It never starts Codex and never reads or writes Codex's own folder: it only checks `PATH` and
  compares paths.
- It says when git does not ignore `.codex/`, so the files could be committed. What koala adds
  holds no token and no path of this computer, only command names. When a file was already there,
  it also says to check the rest of it before you commit it. In a linked git worktree it says that
  Codex may read hooks from the main checkout. When the project's config sets another
  `approvals_reviewer`, it says that koalacode expects you to answer its approval prompts.
- Then start Codex in the project, trust it, and review and accept the ten hooks in `/hooks`. Codex
  skips new or changed hooks until you do. Check that `approvals_reviewer` is `"user"`, the default,
  so that you and not a reviewer agent answer the approval prompts, and use interactive approvals:
  with `approval_policy = "never"` or full access the room cannot ask you before stored text is
  posted.
- With `--json`, the result is `{ client, connected, changed, wrote, project, files, gitIgnores,
  notes, next, undo }`. Each of `files` has `path` and `action`, and for a file left for you `why`
  and the template's `lines`. The text of your own files is never printed.
- To undo it, delete the block from `# koalacode begin` to `# koalacode end` in `config.toml`, and
  the `koalacode-codex-hook` entries from `hooks.json`. Nothing else in them is koala's.
- It refuses to run in an agent session.

The choices are in [D-211](../../docs/decisions/D-211-connect-codex.md).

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

## The Claude Code status line

`koala statusline` prints one line for Claude Code's status line: the room, your role, your live
and reserved leases, pending approvals, unread nudges, and open handoffs when there are any. A value
the room did not send shows as `?`.

- `koala statusline --setup` prints the `statusLine` block to add to `.claude/settings.local.json`
  or your user settings. koalacode never writes Claude Code's settings. Claude Code shows one status
  line, so it replaces any you have. Delete the entry to remove it.
- It reads Claude Code's input only for the session's folder, and asks the room as you, read only,
  within 3 seconds.
- It always exits with 0, because Claude Code blanks the line otherwise. A repository with no room
  shows nothing, and a room that does not answer shows one short line.

The `/koala` commands come with the Claude Code plugin. The choices are in
[D-213](../../docs/decisions/D-213-slash-commands-and-status-line.md).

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

## Exporting a room and forgetting a member

Only an owner can run these commands. Both refuse agent sessions.

- `koala export [--out <file>] [--json]` saves the whole room, including private items and nudges,
  as JSON. Use `--out ../room.json` from the repository root. Paths inside the repository, including
  the default `koala-export.json` in the current directory, are refused. The file has mode `0600`.
  Existing files and links are refused. The terminal shows only a receipt, and `--json` returns the
  file name. The reply limit is 128 MiB and the timeout is two minutes.
- `koala forget <member> [--yes] [--json]` takes a unique name or id. It revokes access, replaces
  the name and permanently deletes the member's content. Events and earlier exports remain.
  Confirm at the prompt or pass `--yes`. With `--json` or without a terminal, `--yes` is required.
  The last owner cannot be forgotten.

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
  `agentShell`, `invalidInput`, `pluginMissing`, `clientNotFound`, `clientTooOld`, `clientFailed`,
  `marketplaceTaken`, `templateMissing`, `adapterNotOnPath`, `codexHome`, `unsafePath`,
  `readFailed` and `writeFailed`.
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
`connect`, `uninstall`, `revoke`, `watch`, `dashboard` and `settings` refuse in any agent session. This guards
against mistakes and is not a security boundary.

**Owned by the Clients lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:clients`.

## Working on a task in its own worktree

`koala task start <task>` takes a task in its own branch and git worktree, so parallel work does
not collide.

- It reads the task from the room. A task that is done, dropped, assigned to another member, or in
  a state this koala does not know is refused.
- It claims the task's paths. Only when the task names none does it use `--path <glob>`, given once
  for each path. A person's claim stays pending for them until one of their sessions claims the
  same paths.
- The branch is the task's own branch, or `--branch <name>` when it has none, or `koala/<task>`. It
  is recorded on the task, and the task becomes yours and `in-progress`.
- The worktree goes next to the repository as `<repository>-<task>`, or where `--worktree <path>`
  says. An existing branch is reused, and a branch that is already checked out is used where it is.
  A folder that is in the way is never written into, and a worktree whose folder was deleted, or
  that lost its `.git`, is reported with `git worktree prune` as the fix, and
  `git worktree unlock` first when it is locked.
- The room renews a claim of yours with exactly the same paths instead of making a new one, and
  moves it to this task. So, before changing anything, start refuses when such a claim is for
  another task, is a plain `koala claim`, or was handed to you by another member without this
  task. Paths that only overlap get a claim of their own. Only a claim your own agent made without
  a task is left to the room.
- It takes the task before it claims, comparing the assignee as it sets it, so of two starts at once
  only one goes on, and a task handed to someone else since it was read is left alone.
- When a step fails, it stops and undoes nothing, as someone else may have changed the task or
  shared the claim meanwhile. It says what is known to be done (the task and what changed on it,
  the claim, the worktree, its folder or branch), shows what git printed as plain text, and, when the room's answer was lost, says what
  may have been done. Then it says to run the same command again, which carries on from there, or
  to see `koala status`. It prints no command to undo anything: use `koala release` and git
  yourself.

`koala task finish`, run in the task's worktree, finds the task from the branch, or takes
`koala task finish <task>`. You write the handoff: in `$VISUAL` or `$EDITOR` on a prepared draft
when you are at a terminal, by answering questions, or with `--done`, `--remaining` and
`--questions`. It shows the handoff and asks before storing it, and `--yes` answers. It is for
yourself unless `--to <member>` says otherwise, and `--client` picks claude-code or codex. It names
the branch, the commit checked out and the worktree's folder name. Then it releases your claims for
the task, including one handed over to you, and never another member's. A claim that ended since it
was read is counted as given up. `--release-only` releases them without a handoff. When the room's
answer to storing the handoff is lost, it says the handoff may be stored, and keeps your claims and
your draft. Ask the recipient whether it arrived before running the same command again. It looks
through the newest open handoffs for one of yours with exactly the same parts and uses it, but it
stores a second one if the first was accepted since, was changed by the room's redaction of secrets,
or is older than the first page.

Neither ever commits, pushes or merges. They change what other members see, so an agent
session is refused. Agents claim paths and post handoffs through their MCP tools instead.
