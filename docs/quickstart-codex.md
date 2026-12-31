# Five-minute quick start for Codex

This takes a member from an invite link to their first tool call that the room records. The owner's
part, once per room, is first. If a step prints an error, look it up by its sentence in
[troubleshooting](troubleshooting.md).

## Before you start

- Node 22.18 or later, and git.
- Codex, signed in with your own account. koalacode never sees that login.
- A koalacode checkout. koalacode is not published as a package yet, so run it from a clone:

  ```sh
  git clone https://github.com/aditsinsinwal/koalacode.git
  cd koalacode
  npm ci
  export PATH="$PWD/node_modules/.bin:$PATH"
  ```

  Put the `export` line, with the checkout's full path, in your shell profile, so every terminal
  and Codex finds `koala`, `koalacode-codex-hook` and `koalacode-mcp`. Check with `koala help` from
  another folder. The line also puts the checkout's other tools, such as
  `tsc` and `biome`, ahead of your own. If that matters, add the folder at the end instead:
  `export PATH="$PATH:<checkout>/node_modules/.bin"`.

## Create a room as the owner

Skip this if someone sent you an invite link. It is the same for both clients.

1. In the checkout, start the room server and keep it running:

   ```sh
   npm run server -- --file <room-file>
   ```

   `<room-file>` is a new file outside any repository. The server prints its local address and a
   **setup code**. Only you use the code, on this computer. Members on other computers need an
   HTTPS address: add `--host`, `--tls-cert`, `--tls-key` and `--name`, as in
   [the two-person check](manual-checks/kc-900.md) and
   [D-118](decisions/D-118-starting-the-server.md). Use the computer's address on a private network
   your team shares for `--host`, not a public address: anyone on the internet could then reach the
   server, and a token works until an owner revokes it with `koala revoke`
   ([troubleshooting](troubleshooting.md#a-lost-or-exposed-token)).
2. In another terminal, in a disposable admin repository (a new folder with `git init`, not your
   project), run `koala init` and answer:
   - **Local server URL:** the address printed after "For koala init and other tools on this
     computer".
   - **Setup code:** paste it at the prompt. Don't pass it as a flag, where other programs can see
     it.
   - **Room name**, **your member name**, and **members** as `name:role` separated by commas.
     Invite yourself too, under a second name, for your own project.
   - **Retention** for events and for content: days or `until-deleted`. You choose.
   - Press Enter to accept the suggested fail mode (`open-reads`), protected paths and approval
     policy.
   - **Network:** `local` if everyone uses this computer, or the server's HTTPS address.
3. `koala init` prints one link per member. Send each link privately to its member. Each works once
   and expires after 72 hours.

## Join a room

In your project's repository, in your own terminal (not one opened inside Codex), run:

```sh
koala join
```

Paste the invite link when it asks. It isn't shown, and it stays out of your shell history.
`koala join '<invite-link>'` also works.

It lists what it will change: the invite it uses, where the room token goes (your keychain, or a
file only you can read) and where the room's address goes. Joining changes nothing in Codex.
Answer `y`. Then, when Codex is on `PATH`, it offers to set Codex up for this project, as
[below](#set-up-codex-for-this-project) shows, and asks again. If you answer `n`, it ends like this:

```text
You joined "demo-room" as pilot-b (contributor).
The token is in your keychain.
Not done:
  - claude adapter: not_applicable. Claude Code was not found on PATH.
  - codex adapter: not_run. You chose not to connect it. Run `koala connect codex` to set it up for this project.
  - koala doctor: not_run. Run `koala doctor` to check this setup.
```

The sign-in belongs to this repository and its worktrees. `koala uninstall` removes it again.

## Check your connection

```sh
koala doctor
```

A working setup with a token file printed this and exited with 0. The Claude Code lines appear even if
you use only Codex:

```text
koala 0.0.0 is installed.
The Claude Code adapter package is present (version 0.0.0).
The Codex adapter package is present (version 0.0.0).
The Claude Code package handler answered a dry-run event.
The Codex hook was not tested, because the dry run only covers the Claude Code handler. Run /hooks in Codex to check that the koalacode hooks are listed and accepted.
Claude Code hook registration was not checked because the dry run only tests the package handler. Use /hooks in Claude Code to confirm koalacode is registered before relying on it.
Only the owner can access the token file.
The room server is reachable on API 1.1.
The room's failMode is open-reads.
No koala room token was found (only tracked files were checked).
```

`echo $?` prints `0` after a good run. That exit code is the answer: 0 means nothing failed. Two
lines above end in a next step and are still fine. They are checks that were not run: the Codex
hook, which `koala doctor` does not dry-run (check `/hooks` as below), and hook registration, a
Claude Code line you can ignore if you use only Codex. With a keychain, the token file line reads "This room uses the keychain instead of a token
file." and the fail mode line says it was not checked; both are fine too. If the exit code is not 0, act on the lines that `koala doctor --json` marks with `"result": "failed"` or with an `"exit"`. A repository that has not joined has no failed line: "You are not signed in to this room." is `not_run` with `"exit": 4`. Look each sentence up in
[troubleshooting](troubleshooting.md#koala-doctor-lines).

## Set up Codex for this project

In your project, in your own terminal, run:

```sh
koala connect codex
```

If you said yes when `koala join` offered it, this is done already, and running it again changes
nothing. It shows what it will write and asks first. `--dry-run` only shows it. It writes, for this
project only:

- `.codex/hooks.json`, with the ten `koalacode-codex-hook` hooks;
- `.codex/config.toml`, with the `koalacode` MCP server at the end, in a block from
  `# koalacode begin` to `# koalacode end`.

It changes nothing else, and no Codex setting. It keeps everything already in those files. If it
cannot add to a file with certainty, it leaves that file as it is and prints the lines to add by
hand. Run it in your project's repository: it refuses when the repository is your home folder, or
when the project's `.codex` is Codex's own folder.

It says when git does not ignore `.codex/`. What koala adds holds no token and no path of your
computer, so you may commit it for your team. A file that was already there may hold your own
settings, such as a token in another server's `env`: check the whole file before you commit it.
To undo it, delete the koalacode block from `config.toml` and the `koalacode-codex-hook` entries
from `hooks.json`.

Then, by hand, because koala does not change Codex's settings for you:

1. Check that `approvals_reviewer` is `"user"`, the default, in your Codex settings and in the
   project's `.codex/config.toml`, so that you, not a reviewer agent, answer koalacode's approval
   prompts. koala says so when the project's config sets another value.
2. Use interactive approvals. With `approval_policy = "never"` or full access, Codex cannot ask you
   before stored text is posted.
3. Start Codex in the project, trust the project if asked, and run `/hooks`. Codex **skips** new or
   changed hooks until you review them there, so review and accept the ten `koalacode-codex-hook`
   commands. Do this again after any koalacode update that changes them. If `/hooks` does not list
   them, or `[features] hooks = false` is set, nothing is checked.

### Without `koala connect codex`

To set it up by hand instead:

1. Merge [the hook template](../packages/adapter-codex/templates/hooks.json) into
   `.codex/hooks.json`, and [the MCP template](../packages/adapter-codex/templates/config.toml)
   into `.codex/config.toml`. Keep the server name `koalacode`.
2. Then do the three steps above.

More detail is in [the Codex notes](platform/codex.md#installing-kc-221-and-differences-from-claude-code).

## Make your first tool call in Codex

1. Ask Codex to read a file in the project, for example "Read README.md and summarise it in one
   line."
2. Ask it: "Call the koalacode `list_events` tool and show me the last `tool.decided` event." The
   tool returns the oldest events first, 100 at a time, so in a busy room the agent pages on with
   `after`. The event names you as the human and `codex` as the client. That is your first
   attributed call.
3. To edit a file, the agent first claims it with `claim_paths`.

In Codex, the hook denies shell commands that run `koala`, and the MCP server does not let an agent
post a handoff. Matching the command text is a guardrail that an alias or script can get around,
not a security boundary. Have the agent use the koalacode MCP tools, and use your own terminal for
the commands below.

## Everyday commands

Run these in your own terminal, in the project. Add `--json` for scripts and `--help` for flags.

| Command                                                                      | What it does                                          |
| ---------------------------------------------------------------------------- | ----------------------------------------------------- |
| `koala status`                                                               | the room, your role, leases, approvals, unread nudges |
| `koala claim '<glob>'`, `koala release <lease-id>`                           | hold files for 30 minutes, or give them back          |
| `koala approve <approval-id>`, `koala deny <approval-id>`                    | decide a request (people only)                        |
| `koala nudge <member> '<note>'`, `koala nudge list`                          | send or read a private note; it never starts a turn   |
| `koala handoff send <member> --done … --remaining … --questions … --confirm` | pass work on (people only)                            |
| `koala handoff list`, `koala handoff accept <id>`                            | see and take over handoffs                            |
| `koala goal`, `koala decisions`, `koala tasks`, `koala brief`                | read or add to project memory                         |
| `koala doctor`, `koala uninstall`                                            | check this setup, or remove it from this repository   |

`koala approve` and `koala deny` show the request, with characters that could hide text written
out, and ask before they decide. The answer defaults to no. They need your terminal: without one
they refuse, and no flag answers for you, so a script or an agent cannot decide. With `--json` the
question goes to the terminal and only the result to stdout. The koalacode hooks also stop an agent
from running them, behind `env`, `sh -c` and other wrappers too.

Codex has no `/koala` commands or koalacode status line yet: its documentation does not say how to
add them. Run `koala status` in your terminal, and ask the agent to call the `room_status` tool.

## Switching between Claude Code and Codex

To carry your own work from one client to the other, send the handoff to yourself and name the
client that will pick it up, for example from Claude Code:

```sh
koala handoff send <your-name> --client codex --done '…' --remaining '…' --questions '…' --confirm
```

The next Codex session that starts, resumes or compacts in the project takes that handoff over: it
accepts it, holds its leases, and shows what was done, what remains and the open questions before
the brief. It does this only for handoffs you wrote to yourself for Codex, and only when the
handoff's `--branch` and `--worktree`, if you gave them, match where the session runs. A sub-agent
never takes one over. A handoff from a teammate still needs `koala handoff accept <id>`.

If the room does not answer in time, the session still shows the handoff and says the room did not
confirm it. Run `koala handoff list` to see whether it was taken over.
