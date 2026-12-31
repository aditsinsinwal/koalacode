# D-211: How `koala connect codex` sets Codex up for a project

- **Status:** Open, 2026-12-29 (KC-292). Proposed by the Clients lane, for the Clients lead to
  decide when the pull request is verified. The scope decision below (writing no
  `approvals_reviewer`) was made by the owner, on the Room lead's recommendation in the review of
  #164.

## Context

The Codex quick start had three steps done by hand: merge the hook template into
`<project>/.codex/hooks.json` and the MCP template into `<project>/.codex/config.toml`, use
interactive approvals with `approvals_reviewer = "user"`, and accept the hooks in Codex's `/hooks`.
Codex loads a trusted project's `.codex/` files and skips new or changed hooks until a person
reviews them (platform notes, Installation and coverage). Codex has no plugin command koalacode
could call for this, so koala writes the two files itself. Brief §2.2 lets an installer edit only
the hook, MCP and status-line config that koalacode owns. Members may already have their own entries
in these files, and the files may be committed.

## Decision

- **The command** is `koala connect codex` (D-203), in `packages/cli/src/codex-connect.ts`, with the
  same flags as `koala connect claude-code`: `--yes`, `--dry-run` and `--json`. It is people only,
  as `connect` already is in the hooks' `PEOPLE_ONLY` list, so no hook file changes.
- **Only koalacode's own config.** It writes koalacode's hook entries into `hooks.json` and the
  `[mcp_servers.koalacode]` tables into `config.toml`, and nothing else. It does not write
  `approvals_reviewer` (see below) or `approval_policy`.
- **This project only, never Codex's own folder.** The project is the git top level. Before it reads
  anything in `<project>/.codex`, in a dry run too, it refuses (`codexHome`) when the project is the
  home folder, as with dotfiles kept in git, or when `<project>/.codex` is Codex's own folder:
  `CODEX_HOME` when set, and `~/.codex` always, since Codex uses it again once `CODEX_HOME` is
  unset (KC-293). Paths are compared by device and inode where they exist, so links and letter
  case on a disk that ignores case do not hide it, and otherwise by where their links point, their
  names ignoring case, and their parents. Only the paths are looked at.
- **No Codex process.** It never starts `codex`, not even `codex --version`: it only checks that
  `codex`, `koalacode-codex-hook` and `koalacode-mcp` are on `PATH`, because the files start those
  two programs by name. `--dry-run` works without them and says it would stop.
- **Bytes first.** Both files are read as bytes and decoded strictly. A file that is not UTF-8, or
  starts with a byte order mark, is left as it is, byte for byte, with the lines to add by hand.
- **The hooks file is JSON.** koala parses it and adds each template group that is missing at the
  end of its event's list. A member's entries keep their order. It writes the file again only when
  the text, without whitespace, is exactly what `JSON.stringify` gives back, so a repeated key, a
  number like `1.0` or an escape like `\u0041` is never changed silently. A file in another layout
  is written as two-space JSON, and the question says so. A `koalacode-codex-hook` entry that is not
  exactly the template's stops the merge.
- **The config is TOML, read without a parser** (no new dependency). koala appends the MCP template
  in one marked block, from `# koalacode begin` to `# koalacode end`, at the end of the file, and
  finds it again by exact text. The rules are strict instead of clever. It leaves the file to the
  member when it has a multi-line string, a value over several lines, `mcp_servers` set as a key at
  the top, a koala block that was edited, moved or repeated, or any other line that names
  `koalacode`. The exact template added by hand counts as present only as a table of its own, with
  no more koalacode keys after it.
- **A file it cannot merge is left as it is.** The other file is still written. The output says
  why and prints the template's lines to add by hand, and the command exits with 4 with
  `connected: false`.
- **It asks first**, showing the whole text of a new file, and for an existing file what it adds.
  The text of a member's own file is never printed, in the question, the dry run or `--json`, since
  it may hold their secrets. `--yes` answers. Without a terminal and without `--yes` nothing
  changes. Before writing it reads each file again and stops if its bytes changed while it asked.
- **Safe writes.** A `.codex` that is a link or not a folder, or a target that is a link or not a
  file, is refused. Each file is replaced in one step through a new file next to it, which is
  removed if the write or the rename fails. A file keeps its mode, and a new one gets the mode the
  umask gives, as the project's other files do.
- **Safe to run twice.** The second run finds everything and reports `changed: false`.
- **Git.** It asks `git check-ignore` whether both files are ignored, and says when they are not.
  What koala adds holds only command names on `PATH`, never a token or a path of this computer.
  When a file was already there, it also tells the person to check the rest of it before committing,
  because their own settings may hold a token. In a linked worktree it says that Codex may read
  hooks from the main checkout.
- **What stays by hand**, printed with every result: accepting the hooks in `/hooks`, which only
  the person can do, checking that `approvals_reviewer` is `"user"`, and using interactive
  approvals. When the project's config sets another `approvals_reviewer`, it adds a note that
  koalacode expects the person to answer its approval prompts. The undo is printed too: delete the
  koalacode block and the `koalacode-codex-hook` entries.
- **`--json`** gives `{ client, connected, changed, wrote, project, files, gitIgnores, notes, next,
  undo }`. Each file has `path` and `action`, and a file left for the person also `why` and the
  template's `lines`.
- **`koala join`** offers it after joining when Codex is on `PATH`, as it does for Claude Code, and
  `--connect` answers yes for both. One flag is enough, because each client has its own question
  and its own `not_run` line when it is not answered. A partial setup reads "It is not fully set up
  yet. Run `koala connect codex` to see what to add by hand.", which also makes sense in `--json`.
- **`koala uninstall`** still changes neither client. It now says so, and points to the undo steps
  `koala connect` printed.
- **`koala doctor`** is unchanged: its Codex sentences are still true.

## No `approvals_reviewer`

The first draft of KC-292's pull request (#164) wrote `approvals_reviewer = "user"` in a second
block at the top of `config.toml`. The Room lead's review recommended that it must not, and the
owner decided to keep it as a printed step. The reason: brief §2.2 lets an installer edit only
koalacode's own hook, MCP and status-line config, and `approvals_reviewer` is Codex's setting for
every approval in the project, not only koalacode's. In a committed file it would also reach
teammates who chose another reviewer. `"user"` is the CLI default
(platform notes, Tool approval), so the setting becomes a printed step, with the reason. A member's
own `approvals_reviewer` no longer stops the merge; it gives a note instead.

No migration is needed: the draft was never merged or released, so no file with its top block
exists outside tests.

## Considered

- **A TOML library.** It would read any valid file, but it is a new dependency (brief §15) and
  writing TOML back would reorder or drop a member's comments.
- **Writing `approvals_reviewer` or `approval_policy`.** Not koalacode's config (above), and the
  member's choice of how much Codex asks.
- **Starting `codex` to check its version or list hooks.** Not needed to write the files. The
  first real run is the check.
- **Writing into Codex's own folder when the project is the home folder.** It would change Codex
  for every project, next to its sign-in file, so koala refuses instead.
- **A separate `--connect-codex` flag for `koala join`.** Two questions already let a person answer
  each one. A script that passes `--connect` wants both.
