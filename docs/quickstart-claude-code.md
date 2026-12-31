# Five-minute quick start for Claude Code

This takes a member from an invite link to their first tool call that the room records. The owner's
part, once per room, is first. If a step prints an error, look it up by its sentence in
[troubleshooting](troubleshooting.md).

## Before you start

- Node 22.18 or later, and git.
- Claude Code 2.1.295 or later, signed in with your own account. koalacode never sees that login.
- A koalacode checkout. koalacode is not published as a package yet, so run it from a clone:

  ```sh
  git clone https://github.com/aditsinsinwal/koalacode.git
  cd koalacode
  npm ci
  export PATH="$PWD/node_modules/.bin:$PATH"
  ```

  Put the `export` line, with the checkout's full path, in your shell profile, so every terminal
  and Claude Code finds `koala`. Check with `koala help` from another folder. The line also puts the checkout's other tools, such as
  `tsc` and `biome`, ahead of your own. If that matters, add the folder at the end instead:
  `export PATH="$PATH:<checkout>/node_modules/.bin"`.

## Create a room as the owner

Skip this if someone sent you an invite link.

1. In the checkout, start the room server and keep it running:

   ```sh
   npm run server -- --file <room-file>
   ```

   `<room-file>` is a new file outside any repository, such as `~/koalacode-rooms/demo.db`. The
   server prints its local address and a **setup code**. Only you use the code, on this computer.
   Members on other computers need an HTTPS address: add `--host`, `--tls-cert`, `--tls-key` and
   `--name`, as in [the two-person check](manual-checks/kc-900.md) and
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
     Invite yourself too, under a second name, for your own project: for example
     `pilot-a:operator,pilot-b:contributor`.
   - **Retention** for events and for content: days (7, 30, 90, 180, 365 or your own number) or
     `until-deleted`. Nothing is suggested here. You choose.
   - Press Enter to accept the suggested fail mode (`open-reads`), protected paths and approval
     policy.
   - **Network:** `local` if everyone uses this computer, or the server's HTTPS address.
3. `koala init` prints one link per member:

   ```text
   pilot-b: http://127.0.0.1:5625/join#[code]
   Each invite link works once and expires after 72 hours. These links work only on this computer.
   The owner token is in a file only you can read.
   ```

   Send each link privately to its member. Anyone holding a link can join as that member.

## Join a room

In your project's repository, in your own terminal (not one opened inside Claude Code), run:

```sh
koala join
```

Paste the invite link when it asks. It isn't shown, and it stays out of your shell history.
`koala join '<invite-link>'` also works.

It shows what it will change and asks first:

```text
koala join will:
  - Use the invite at https://room.example.internal:5625. It works once.
  - The room token, in your macOS keychain (service `koalacode`, account <id>). If that fails, in <config>/koalacode/tokens/<id> (mode 0600).
  - The room's name and address, in <config>/koalacode/rooms/<id>.json (mode 0600).
  - Nothing in Claude Code or Codex is changed by joining.
Join the room? [y/N]
```

Answer `y`. When Claude Code is on your PATH, `koala join` then offers to connect it, which is the
next section. Answer `n` to do that later. Without a terminal, `koala join --yes --connect` does both
without asking. When Codex is on your PATH too, it also offers to set Codex up for the project, and
`--connect` answers that as well.

```text
You joined "demo-room" as pilot-b (contributor).
The token is in your keychain.
Not done:
  - claude adapter: not_run. You chose not to connect it. Run `koala connect claude-code` to connect it.
  - codex adapter: not_applicable. Codex was not found on PATH.
  - koala doctor: not_run. Run `koala doctor` to check this setup.
```

The sign-in belongs to this repository and its worktrees. Another clone needs its own
`koala join`. `koala uninstall` removes it again.

## Connect Claude Code

You need Claude Code 2.1.295 or later. In your own terminal, run:

```sh
koala connect claude-code
```

It lists the commands it will run, which are Claude Code's own, and asks first:

```text
To connect Claude Code 2.1.358 to koalacode, koala will run Claude Code's own commands:
  - claude plugin marketplace add <checkout>/packages/adapter-claude-code --scope user --json
  - claude plugin install koala@koalacode --scope user --json
They install the koalacode plugin for your user, so every new Claude Code session loads it from <checkout>/packages/adapter-claude-code/plugin. In a repository that has not joined a room it does nothing.
Connect Claude Code? [y/N]
```

Answer `y`. It says what it ran, where Claude Code loads the plugin from, and how to undo it. Add
`--dry-run` to see the commands without running anything. Running it again changes nothing.

Then start a new Claude Code session in your project, or run `/reload-plugins` in an open one. Run
`/hooks` and check that koalacode's hooks are listed. Keep the checkout where it is and run `npm ci`
in it after each pull: every session loads the plugin from it.

To undo it, run `claude plugin uninstall koala@koalacode --scope user`, then
`claude plugin marketplace remove koalacode`.

Instead of connecting, you can start Claude Code with the plugin for one session:
`claude --plugin-dir <checkout>/packages/adapter-claude-code/plugin`. Once Claude Code is connected you
don't need it.

## Check your connection

```sh
koala doctor
```

A working setup with a token file printed this and exited with 0:

```text
koala 0.0.0 is installed.
The Claude Code adapter package is present (version 0.0.0).
The Codex adapter package is present (version 0.0.0).
The Claude Code package handler answered a dry-run event.
The Codex hook was not tested, because the dry run only covers the Claude Code handler. Run /hooks in Codex to check that the koalacode hooks are listed and accepted.
Claude Code hook registration was not checked because the dry run only tests the package handler. Use /hooks in Claude Code to confirm koalacode is registered before relying on it.
Claude Code loads the koalacode plugin (koala@koalacode, user scope) from this checkout: <checkout>/packages/adapter-claude-code/plugin
Only the owner can access the token file.
The room server is reachable on API 1.1.
The room's failMode is open-reads.
No koala room token was found (only tracked files were checked).
```

`echo $?` prints `0` after a good run. That exit code is the answer: 0 means nothing failed. Two
lines above end in a next step and are still fine. They are checks that were not run: the Codex
hook, which `koala doctor` does not dry-run, and hook registration, which you check with `/hooks`
in Claude Code. With a keychain, the token file line reads "This room uses the keychain instead of a token
file." and the fail mode line says it was not checked; both are fine too. If the exit code is not 0, act on the lines that `koala doctor --json` marks with `"result": "failed"` or with an `"exit"`. A repository that has not joined has no failed line: "You are not signed in to this room." is `not_run` with `"exit": 4`. If you start Claude Code with `--plugin-dir` instead of connecting it, "The koalacode plugin (koala@koalacode) is not installed in Claude Code." is `failed` with `"exit": 4`, and you can ignore it. Look each sentence up in
[troubleshooting](troubleshooting.md#koala-doctor-lines).

## Make your first tool call in Claude Code

1. Ask Claude to read a file in the project, for example "Read README.md and summarise it in one
   line."
2. Ask it: "Call the koala `list_events` tool and show me the last `tool.decided` event." The
   tool returns the oldest events first, 100 at a time, so in a busy room the agent pages on with
   `after`. The event names you as the human and `claude-code` as the client. That is your first
   attributed call.
3. To edit a file, the agent first claims it with `claim_paths`. If someone else holds it, the
   refusal names them and suggests a `koala nudge` command.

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

## In Claude Code: `/koala` and the status line

Type `/koala status`, `/koala claim '<glob>'`, `/koala handoff`, `/koala nudge <member> <note>`,
`/koala approve` or `/koala task` in Claude Code. They use the koalacode tools, and you approve a
handoff's text before it is sent. `/koala approve` lists what waits for you: you decide in your own
terminal with `koala approve <id>` or `koala deny <id>`. If another command is already called
`/koala`, use `/koala:koala`.

To see the room under the prompt, run `koala statusline --setup` and add the block it prints to
`.claude/settings.local.json` in the project or to your user settings. koalacode does not change
Claude Code's settings itself. The line shows the room, your role, your leases, pending approvals
and unread nudges, for example `koala sample · contributor · 1 lease · 0 approvals · 2 nudges`.

## Switching between Claude Code and Codex

To carry your own work from one client to the other, send the handoff to yourself and name the
client that will pick it up, for example from Codex:

```sh
koala handoff send <your-name> --client claude-code --done '…' --remaining '…' --questions '…' --confirm
```

The next Claude Code session that starts, resumes or compacts in the project takes it over: it
accepts it, holds its leases, and shows what was done, what remains and the open questions before
the brief. It does this only for handoffs you wrote to yourself for Claude Code, and only when the
handoff's `--branch` and `--worktree`, if you gave them, match where the session runs. A sub-agent
never takes one over. A handoff from a teammate still needs `koala handoff accept <id>`.

If the room does not answer in time, the session still shows the handoff and says the room did not
confirm it. Run `koala handoff list` to see whether it was taken over.
