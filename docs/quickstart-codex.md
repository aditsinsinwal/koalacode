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
  another folder.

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
   [D-118](decisions/D-118-starting-the-server.md).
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
koala join '<invite-link>'
```

It lists what it will change: the invite it uses, where the room token goes (your keychain, or a
file only you can read) and where the room's address goes. It changes nothing in Codex. Answer `y`:

```text
You joined "demo-room" as pilot-b (contributor).
The token is in your keychain.
Not done:
  - claude adapter: not_applicable. Claude Code was not found on PATH.
  - codex adapter: not_run. Codex was found, but its adapter cannot be installed yet. Nothing in it was changed.
  - koala doctor: not_run. Run `koala doctor` to check this setup.
```

The sign-in belongs to this repository and its worktrees. `koala uninstall` removes it again.

## Check your connection

```sh
koala doctor
```

Look for these lines:

```text
koala 0.0.0 is installed.
koalacode has no Codex adapter yet. Check the release notes for Codex support.
The room server is reachable on API 1.1.
No koala room token was found (only tracked files were checked).
```

`koala doctor` does not test the Codex hooks yet, so its Codex lines are `not_run`. You check them in
Codex, below. Any other line with a next step after it needs your attention.

## Set up Codex for this project

`koala join` does not change Codex yet. In your project:

1. Merge [the hook template](../packages/adapter-codex/templates/hooks.json) into
   `.codex/hooks.json`, and [the MCP template](../packages/adapter-codex/templates/config.toml)
   into `.codex/config.toml`. Keep the server name `koalacode`.
2. Use interactive approvals, with `approvals_reviewer = "user"`.
3. Start Codex in the project, trust the project if asked, and run `/hooks` to check that the ten
   `koalacode-codex-hook` commands are listed.

More detail is in [the Codex notes](platform/codex.md#installing-kc-221-and-differences-from-claude-code).

## Make your first tool call in Codex

1. Ask Codex to read a file in the project, for example "Read README.md and summarise it in one
   line."
2. Ask it: "Call the koalacode `list_events` tool and show me the newest `tool.decided` event." The
   event names you as the human and `codex` as the client. That is your first attributed call.
3. To edit a file, the agent first claims it with `claim_paths`.

A Codex agent cannot run `koala` in its shell, and cannot post a handoff. Use the koalacode MCP tools
in Codex, and your own terminal for the commands below.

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
