# D-211: How `koala connect codex` sets Codex up for a project

- **Status:** Open, 2026-12-29 (KC-292). Proposed by the Clients lane, for the Clients lead to
  decide when the pull request is verified.

## Context

The Codex quick start had three steps done by hand: merge the hook template into
`<project>/.codex/hooks.json` and the MCP template into `<project>/.codex/config.toml`, use
interactive approvals with `approvals_reviewer = "user"`, and accept the hooks in Codex's `/hooks`.
Codex loads a trusted project's `.codex/` files and skips new or changed hooks until a person
reviews them (platform notes, Installation and coverage). Codex has no plugin command koalacode
could call for this, so koala writes the two files itself. The files belong to the project, not to
Codex's own folder, which koalacode never opens. Members may already have their own entries in
them, and the files may be committed.

## Decision

- **The command** is `koala connect codex` (D-203), in `packages/cli/src/codex-connect.ts`, with the
  same flags as `koala connect claude-code`: `--yes`, `--dry-run` and `--json`. It is people only,
  as `connect` already is in the hooks' `PEOPLE_ONLY` list, so no hook file changes.
- **This project only.** The project is the git top level. It writes nothing anywhere else.
- **No Codex process.** It never starts `codex`, not even `codex --version`: it only checks that
  `codex`, `koalacode-codex-hook` and `koalacode-mcp` are on `PATH`, because the files start those
  two programs by name. `--dry-run` works without them and says it would stop.
- **The hooks file is JSON.** koala parses it and adds each template group that is missing at the
  end of its event's list. A member's entries keep their order. It writes the file again only when
  the text, without whitespace, is exactly what `JSON.stringify` gives back, so a repeated key, a
  number like `1.0` or an escape like `A` is never changed silently. A file in another layout
  is written as two-space JSON, and the question says so. A `koalacode-codex-hook` entry that is not
  exactly the template's stops the merge.
- **The config is TOML, read without a parser** (no new dependency). koala writes two marked blocks,
  each from `# koalacode begin` to `# koalacode end`: `approvals_reviewer = "user"` at the very top,
  because top-level keys must come before any table, and the MCP template at the very end. On the
  next run it finds its blocks by exact text. The rules are strict instead of clever. It leaves the
  file to the member when it has a BOM or text that is not UTF-8, a multi-line string, a value over
  several lines, `mcp_servers` set as a key at the top, an `approvals_reviewer` other than `"user"`
  at the top, a koala block that was edited or moved, or any other line that names `koalacode`. The
  exact template added by hand counts as present.
- **A file it cannot merge is left as it is.** The other file is still written. The output says
  why and prints the lines to add by hand, and the command exits with 4 with `connected: false`.
- **It asks first**, showing the whole text of a new file, and for an existing file what it adds.
  The text of a member's own file is never printed, in the question, the dry run or `--json`, since
  it may hold their secrets. `--yes` answers. Without a terminal and without `--yes` nothing
  changes. Before writing it reads each file again and stops if it changed while it asked.
- **Safe writes.** A `.codex` that is a link or not a folder, or a target that is a link or not a
  file, is refused. Each file is replaced in one step through a new file next to it. A file keeps
  its mode, and a new one gets the mode the umask gives, as the project's other files do.
- **Safe to run twice.** The second run finds everything and reports `changed: false`.
- **Git.** It asks `git check-ignore` whether `.codex/` is ignored, and says when it is not, so the
  files may be committed. They hold only command names on `PATH`, never a token or a path of this
  computer. In a linked worktree it says that Codex may read hooks from the main checkout.
- **What stays by hand**: interactive approvals (`approval_policy`), which koala does not change for
  the member, and accepting the hooks in `/hooks`, which only the person can do. Every result prints
  both, and the undo: delete the koalacode blocks and the `koalacode-codex-hook` entries.
- **`koala join`** offers it after joining when Codex is on `PATH`, as it does for Claude Code, and
  `--connect` answers yes for both. One flag is enough, because each client has its own question
  and its own `not_run` line when it is not answered.
- **`koala uninstall`** still changes neither client. It now says so, and points to the undo steps
  `koala connect` printed.
- **`koala doctor`** is unchanged: its Codex sentences are still true.

## Considered

- **A TOML library.** It would read any valid file, but it is a new dependency (brief §15) and
  writing TOML back would reorder or drop a member's comments.
- **One block at the end only.** `approvals_reviewer` at the end of the file would land inside the
  last table, where Codex would not read it as a top-level key.
- **Writing `approval_policy`.** It is the member's choice of how much Codex asks, and some members
  set it per profile. koala prints the advice instead.
- **Starting `codex` to check its version or list hooks.** Not needed to write the files, and the
  task allows at most `--version`. The first real run is the check.
- **A separate `--connect-codex` flag for `koala join`.** Two questions already let a person answer
  each one. A script that passes `--connect` wants both.
