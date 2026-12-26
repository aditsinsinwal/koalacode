# capture-hooks

A hook that records the shape of the input Claude Code or Codex sends: key names and value types,
never values. The owner installs it by hand, following
[docs/manual-checks/capture.md](../../docs/manual-checks/capture.md). Task KC-202.

```sh
node <repo>/scripts/capture-hooks/capture.ts <client> <EventName> <output-dir>
```

`client` is `claude-code` or `codex`. `EventName` is one of `EVENTS` in `shape.ts`. `output-dir` is
an absolute path outside any git repository. It must be missing, or yours with mode 0700.

It always exits 0 and prints nothing. If any argument or the directory is refused, it writes
nothing.

## What a file holds

- `shape`: the payload with each value replaced by its type. Array entries with the same shape are
  merged.
- Key names are kept only when they are short plain identifiers, at the top level, in documented
  objects, and one level into `tool_input` and `tool_response` of Claude Code's built-in tools.
  Elsewhere they become `<key1>`, `<key2>`. All Codex tool fields are hidden.
- `derived.flags`: which built-in tool, `SessionStart` source or `SessionEnd` reason it was, from
  fixed lists. An MCP tool is marked as such, without its name.
- `derived.idFits`: whether an id matches `^[A-Za-z0-9_-]{1,64}$`.
- `derived.tags`: 12 hex characters of HMAC-SHA256 of an id, keyed with the `salt` file in the
  output directory. Equal tags mean equal ids. Do not share `salt`.
- `derived.absolute`: whether each path field is absolute.
- `derived.envSessionIdMatches`: whether `CLAUDE_CODE_SESSION_ID` equals `session_id`. `null` when
  unknown.
- `skipped` replaces `shape` and `derived` when input is over 1 MiB or is not JSON.

A key that looks like an identifier and sits in a position listed above is kept, even if a client
used it to carry data. Read the files before sharing them.
