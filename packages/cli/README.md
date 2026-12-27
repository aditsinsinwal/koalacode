# koalacode

The `koala` command, also installed as `koalacode`.

So far it has `koala help`, `koala --version`, `koala join` and `koala uninstall`. The full list of
names is in [D-203](../../docs/decisions/D-203-cli-names.md).

## Joining a room

`koala join <invite-link>`, run inside your repository, shows what it will store, asks, and trades
the link for your room token. `--yes` answers the question. The link must be
`https://.../join#<code>`, or `http://` to this computer only. It works once.

It does not yet install anything in Claude Code or Codex, or run `koala doctor`, and says so in its
result. `koala uninstall` removes the token and room details for the repository. The empty config
folders stay.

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
