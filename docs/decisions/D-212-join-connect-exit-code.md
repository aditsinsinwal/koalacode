# D-212: `koala join --connect` exits with 0 when the join worked

- **Status:** Decided by the owner, 2026-12-30 (KC-294).

## Context

After joining, `koala join` offers to connect Claude Code and to set Codex up for the project
(D-210, D-211). `--connect` answers yes to both. Connecting can fail after the join itself worked:
for example, Codex's `.codex` is a link, or a file is left for the person to edit. The question was
whether `koala join` should then exit with 4 ("not set up") or keep 0.

## Decision

`koala join` exits with 0 when the join itself succeeded, even if a connect step failed. The owner
decided this.

- The text says that you joined, and lists the failed step with its reason under "Not done".
- `--json` reports it as a step with `result: 'failed'` and a `reason` that names the command to
  run.
- A script that needs to know whether the clients are connected reads the steps in
  `koala join --json`, or runs `koala connect claude-code` or `koala connect codex` again. Each of
  those has its own exit codes.

## Why

The join worked and its invite link is spent: it works once. A non-zero exit could make a script
retry a join that can no longer work. The failed step is already reported in the text and in
`--json`, so nothing is hidden.

## Considered

- **Exit 4 when `--connect` was given and a step failed.** It would tell a script at once that
  something is not set up, but it reads as if the join failed, and invites a retry with a spent
  link.
