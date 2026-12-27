# koalacode

The `koala` command, also installed as `koalacode`.

Use `koala help` for commands or `koala help <command>` for flags. The full list of
names is in [D-203](../../docs/decisions/D-203-cli-names.md).

## Joining a room

`koala join <invite-link>`, run inside your repository, shows what it will store, asks, and trades
the link for your room token. `--yes` answers the question. The link must be
`https://.../join#<code>`, or `http://` to this computer only. It works once.

It does not yet install anything in Claude Code or Codex, or run `koala doctor`, and says so in its
result. `koala uninstall` removes the token and room details for the repository. The empty config
folders stay.

## Everyday commands

Run these inside a joined repository. Older servers may need an update.

| Example                                                                                             | What it does                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `koala status`                                                                                      | Show your role, leases, relevant approvals and inbox counts.                                                                                                                                                                                               |
| `koala claim 'src/**' 'test/**' --reason-free`                                                      | Claim quoted globs together. A reason is never required. The result includes the fence and expiry.                                                                                                                                                         |
| `koala release l_1 l_2`                                                                             | Give back the named leases. Use `--all` for all of yours.                                                                                                                                                                                                  |
| `koala approve a_1`                                                                                 | Approve this request from your own terminal. Omit the ID to list pending requests.                                                                                                                                                                         |
| `koala deny a_2`                                                                                    | Deny this request. Without an ID neither command makes a decision.                                                                                                                                                                                         |
| `koala members`                                                                                     | List members, roles and membership states.                                                                                                                                                                                                                 |
| `koala settings`                                                                                    | Read the room settings.                                                                                                                                                                                                                                    |
| `koala settings retention 30`                                                                       | Keep events for 30 days. Use 1–3650 or `until-deleted`. Omit the value to see both retention periods. Content retention stays unchanged.                                                                                                                   |
| `koala nudge sam "Can I take the API work?"`                                                        | Send a private note by name or member ID. Add `--shared` to share it.                                                                                                                                                                                      |
| `koala nudge --read`                                                                                | Show up to 100 unread notes and mark those notes read. Repeat for more.                                                                                                                                                                                    |
| `koala handoff sam --done "Added routes" --remaining "Test errors" --open-questions "Which cases?"` | Confirm a shared handoff to a member by name or ID. Without text flags, edit the three JSON fields in your terminal editor (`VISUAL` or `EDITOR`, executable only) or answer the prompts.                                                                  |
| `koala handoff`                                                                                     | List open handoffs to you.                                                                                                                                                                                                                                 |
| `koala handoff --accept h_1`                                                                        | Accept a handoff and show any transferred leases.                                                                                                                                                                                                          |
| `koala tasks --mine --open`                                                                         | List tasks. Each filter is optional.                                                                                                                                                                                                                       |
| `koala export --out ../room.json`                                                                   | Save all room data including private items with mode `0600`. The default is `koala-export.json` in the current directory. Only the filename is printed, even with `--json`. Use `--force` to replace a regular file. Keep exports outside version control. |

Approvals and denials require a person. Members, settings and exports require the owner outside
an agent session. Shortening retention removes older events at the next daily prune. Retention
changes and sending handoffs ask for confirmation. Use `--yes` after reviewing the change when
running without a terminal or with `--json`.

## Output

- Every command takes `--json`. The result, or the error, is one line of JSON on stdout.
- Without `--json`, results go to stdout and errors go to stderr: a sentence, then what to do next.
- A JSON error is `{ "code", "params", "message", "next" }`. Codes from the room are listed in
  [api-v1](../../docs/api-v1.md). The command adds its own: `usage`, `internal`, `notConnected`,
  `notARepository`, `gitUnavailable`, `configDirUnusable`, `configInRepository`, `configInvalid`,
  `tokenMissing`, `tokenFileExposed`, `keychainUnavailable`, `tokenStoreFailed`, `sessionUnusable`
  and `invalidInput`.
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
(`CODEX_THREAD_ID` or `CODEX_SESSION_ID`, an unverified lead) they always refuse. `join` and
`uninstall` refuse in any agent session. This guards against mistakes and is not a security
boundary.

**Owned by the Clients lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:clients`.
