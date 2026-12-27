# koalacode

The `koala` command, also installed as `koalacode`.

So far this package holds the foundation (KC-211): `koala help`, `koala --version`, where the room
connection is kept, and the framework later commands use. There are no room commands yet. The full
list of names is in [D-203](../../docs/decisions/D-203-cli-names.md).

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
missing or unusable there, commands that talk to the room refuse. Codex sessions are not detected
yet.

**Owned by the Clients lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:clients`.
