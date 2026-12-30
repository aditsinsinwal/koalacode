# D-210: How `koala connect claude-code` installs the plugin

- **Status:** Open, 2026-12-29 (KC-291). Proposed by the Clients lane, for the Clients lead to
  decide when the pull request is verified.

## Context

Until now a person started Claude Code with
`claude --plugin-dir <checkout>/packages/adapter-claude-code/plugin` every time. One command should connect Claude Code to
koalacode, be safe to run twice, and say plainly what it did. Brief §2.2 and the platform notes §13
allow an installer to change Claude Code only through Claude Code's own `claude plugin` commands,
never by editing its settings or reading its login.

The plugin's `.mcp.json` starts the MCP server at `${CLAUDE_PLUGIN_ROOT}/../../mcp/src/main.ts`, so
the plugin only works where it sits in the checkout. Claude Code copies an installed plugin into its
cache, except one whose marketplace was added from a local folder and whose source is a relative
path in it: that one loads in place from the folder (platform notes §6).

## Decision

- **The command** is `koala connect claude-code` (D-203). `koala connect codex` is kept for Codex,
  and says it cannot connect Codex yet. KC-292 has since built it
  ([D-211](D-211-connect-codex.md)).
- **A marketplace in the adapter.** `packages/adapter-claude-code/.claude-plugin/marketplace.json`
  names the marketplace `koalacode`, with one plugin, `koala`, at `./plugin`. It has only the
  required fields. It sits in the Clients lane's adapter, not at the repository root.
- **Claude Code's own commands, user scope.** With an argument array and no shell, it runs
  `claude --version`, `claude plugin marketplace list --json` and `claude plugin list --json`, then
  only what is missing: `claude plugin marketplace add <checkout>/packages/adapter-claude-code
  --scope user --json` and `claude plugin install koala@koalacode --scope user --json`. Then it lists
  the plugins again to report where the plugin loads from. User scope means every new Claude Code
  session loads it. In a repository that has not joined a room the plugin does nothing.
- **Safe to run twice.** Nothing is run when the marketplace and a user-scope install are already
  there. A `koalacode` marketplace that is not this checkout's folder is never replaced: it says so
  and names the command to remove it.
- **Claude Code 2.1.295 or later**, the version the plugin's hooks need (platform notes §1).
- **It asks first**, listing the commands. `--yes` answers. `--dry-run` prints the exact commands and
  the undo commands, and runs nothing, not even `claude --version`.
- **It says what it did or why not**: `clientNotFound`, `clientTooOld`, `clientFailed` with Claude
  Code's own message, `marketplaceTaken`, `pluginMissing`, and a plugin that is off, elsewhere or a
  stale copy. Every outcome ends with what to do next: start a new Claude Code session or run
  `/reload-plugins`, then check `/hooks`. The undo is `claude plugin uninstall koala@koalacode
  --scope user` and `claude plugin marketplace remove koalacode`.
- **`koala join`** offers the same step after joining, when it can ask, or with `--connect`. `--yes`
  still answers only the join, so a script never changes Claude Code without saying so.
- **`koala doctor`** adds a `claude-code plugin` check from `claude plugin list --json`. It passes only
  when `koala@koalacode` is installed at user scope, is on, and loads from this checkout. An install
  only at `project` or `local` scope fails, naming the scope and its `projectPath`: the list may show
  another project's install, so it is never taken for this one. A copy in Claude Code's cache is
  compared with the checkout file by file (the plugin manifest, the hooks, the hook script and
  `.mcp.json`) and reported as probably older when they differ. Those are koalacode's own files,
  the only ones it reads under Claude Code's folder. Another enabled plugin named `koala` fails a
  second check, because only one plugin of a name runs its hooks.
- **People only.** The command is marked `peopleOnly` and `connect` is in the hooks' `PEOPLE_ONLY`
  list, with the hooks rebuilt. The CLI refuses it in an agent session with `person-only`, and the
  hooks stop an agent's `koala connect` even when it strips its session variables, because it
  changes Claude Code for every project.

## Considered

- **A marketplace at the repository root.** It is the usual place, but root files are the Room
  lane's, and the adapter folder keeps the relative path short.
- **A marketplace from the GitHub repository.** It would install a copy in Claude Code's cache, where
  the MCP server's relative path does not exist.
- **A shell alias for `claude --plugin-dir`.** It edits a shell file koalacode does not own, and
  works only in that shell.
- **Writing `enabledPlugins` or `extraKnownMarketplaces` into Claude Code's settings.** Forbidden:
  only Claude Code's own commands change its files.
- **Project scope.** It would put a change in every repository's `.claude/settings.json`, which
  other members share.
