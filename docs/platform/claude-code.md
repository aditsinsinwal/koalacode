# Claude Code platform notes (KC-201)

The reference for building the koalacode plugin for Claude Code. It records only what Anthropic's
documentation says. Where the documentation does not settle something, the text says **Unknown** and
the question is listed under [Unknowns](#18-unknowns-to-check-by-hand).

- **Checked:** 2026-12-26, against pages under `https://code.claude.com/docs/en/`. Each section
  names its pages. Repeat the check before each release.
- Blockquotes are exact quotations, with links removed. Text marked **koalacode:** is our own
  inference or recommendation.
- Example JSON follows the documented examples. Paths and ids in it are made up.
- Nothing here has been tried against a running Claude Code.

## 1. Version floor

Several behaviours koalacode needs arrived in recent releases.

| Needed for                                             | Minimum version |
| ------------------------------------------------------ | --------------- |
| `onFailure: "block"` on a hook (fail closed)           | 2.1.295         |
| `model` in tool-event and `Stop` hook input            | 2.1.345         |
| `PreToolUse` `Bash` matcher also sees Monitor commands | 2.1.314         |
| `mcp_server` object in tool-event input                | 2.1.274         |
| `Interrupt` hook                                       | 2.1.335         |

Sources: <https://code.claude.com/docs/en/hooks> (checked 2026-12-26).

**koalacode:** `koala doctor` should require 2.1.295 or later and say why.

## 2. Hooks: configuration

Source: <https://code.claude.com/docs/en/hooks>, checked 2026-12-26.

### Where hooks live

| Location                       | Scope                          |
| ------------------------------ | ------------------------------ |
| `~/.claude/settings.json`      | all the user's projects        |
| `.claude/settings.json`        | one project, committable       |
| `.claude/settings.local.json`  | one project, not committed     |
| managed policy settings        | organisation                   |
| plugin `hooks/hooks.json`      | while the plugin is enabled    |
| skill or sub-agent frontmatter | while that component is active |

koalacode uses the plugin's `hooks/hooks.json`. The shape, under a top-level `hooks` key:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Edit|Write",
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "args": ["${CLAUDE_PLUGIN_ROOT}/hooks/pre-tool-use.js"],
            "timeout": 5,
            "onFailure": "block"
          }
        ]
      }
    ]
  }
}
```

With `args`, the command is spawned directly with no shell. Without `args`, it runs through `sh -c`
on macOS and Linux. Handler types are `command`, `http`, `mcp_tool`, `prompt` and `agent`.
`SessionStart` supports only `command` and `mcp_tool`. koalacode must not use `prompt` or `agent`
hooks, because both send model requests.

### Matchers

| Matcher value                                        | How it is read                           |
| ---------------------------------------------------- | ---------------------------------------- |
| `"*"`, `""` or omitted                               | every occurrence                         |
| only letters, digits, `_`, `-`, spaces, `,` and `\|` | exact string, or list of exact strings   |
| any other character                                  | unanchored JavaScript regular expression |

`mcp__memory` therefore matches no tool. Use `mcp__memory__.*`. `UserPromptSubmit` and `Stop` have
no matcher support, and a matcher on them is ignored.

### Parallel execution and precedence

> When an event fires, its matching hooks run in parallel.

> When multiple PreToolUse hooks return different decisions, precedence is `deny` > `defer` > `ask` > `allow`.

The same handler defined in two settings files runs once. A plugin's copy stays separate. When
several hooks rewrite a tool's input, the hooks guide
(<https://code.claude.com/docs/en/hooks-guide>) says:

> Claude Code doesn't merge the rewrites or guarantee which rewrite the tool runs with.

A hook's `deny` holds in every permission mode:

> `PreToolUse` hooks fire before any permission-mode check, in every permission mode, including `dontAsk`.

A hook's `allow` does not override deny or ask permission rules.

### What can disable or skip hooks

- `disableAllHooks: true` in a settings file. It also turns off a custom status line. A project's
  `false` overrides a user's `true`. Outside managed settings it cannot disable managed hooks.
- Managed `allowManagedHooksOnly` blocks plugin hooks unless managed `enabledPlugins` forces the
  plugin on. Managed `strictPluginOnlyCustomization` blocks user and project hooks, not plugin hooks.
- `--safe-mode` (customisations off) and `--bare` (no discovery of hooks, skills or MCP servers).
- Disabling or uninstalling the plugin.
- Workspace trust: in an interactive session, hooks from settings files are held back until the
  trust dialog is accepted. A project-scope plugin also loads only after trust.
- Two enabled plugins with the same name: only one registers its hooks.
- A plugin that finishes loading after the session starts may miss `SessionStart`.

Sources: <https://code.claude.com/docs/en/hooks>,
<https://code.claude.com/docs/en/settings-reference>,
<https://code.claude.com/docs/en/cli-reference>,
<https://code.claude.com/docs/en/plugins/loading> (checked 2026-12-26).

koalacode cannot prevent any of these (brief §16). At best the result can be detected afterwards. No
command does that yet: a `koala audit` is planned.

## 3. Hooks: results, failure and timeouts

Source: <https://code.claude.com/docs/en/hooks>, checked 2026-12-26.

### Exit codes

| Outcome                                        | Effect                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------- |
| exit 0                                         | success. JSON on stdout is applied                                    |
| exit 2                                         | blocks, on events that can block. stderr is the reason                |
| any other exit, failure to start, invalid JSON | non-blocking error. **The action goes ahead**                         |
| timeout                                        | hook is cancelled and its output discarded. **The action goes ahead** |

JSON that passes validation is applied even with an exit code other than 0 or 2.

> Exit code 1 without valid JSON output is a non-blocking error unless the hook is one whose failure blocks the action. To enforce a policy, use `exit 2`.

> On `PreToolUse`, a timed-out `command`, `http`, or `mcp_tool` hook doesn't block the tool call, except for hooks whose failure blocks the action.

**Hooks fail open by default.** To fail closed:

> To block the action instead, set `"onFailure": "block"` on a `command`, `http`, or `mcp_tool` hook. Requires Claude Code v2.1.295 or later.

With `"block"`, these count as failures: cannot start, exit code other than 0 or 2, timeout, and
unparseable or invalid JSON. The failure then behaves like exit 2. It has no effect on `Stop`,
`SubagentStop` or async hooks.

**koalacode:** the room's `failMode` (brief §8) is applied by our script, which catches server
errors itself. `onFailure` covers only a script that crashes or hangs. Register `PreToolUse` in two
matcher groups: write and execute tools with `onFailure: "block"`, read tools without it. A crashed
hook then behaves like `open-reads` in every room: a room set to `open` still has writes blocked, and
a room set to `closed` still has reads allowed.

### Timeouts

The `timeout` field is in seconds.

| Hook                          | Default                              |
| ----------------------------- | ------------------------------------ |
| command, HTTP, MCP tool hooks | 600 s                                |
| `UserPromptSubmit`            | 30 s                                 |
| `SessionEnd`                  | 1.5 s budget shared by all its hooks |

> SessionEnd hooks have a default timeout of 1.5 seconds.

A per-hook `timeout` in a settings file raises that budget, up to 60 s. A plugin cannot:

> Timeouts set on plugin-provided hooks don't raise the budget.

The environment variable `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS` also overrides it.

**koalacode:** enforce the 800 ms limit (brief §8) inside the script with an abort signal, and set
`timeout` a few seconds higher as a backstop. Whether `timeout` accepts fractions is **Unknown**.

### JSON output common to all events

Print one JSON object and nothing else on stdout.

| Field              | Meaning                                                                |
| ------------------ | ---------------------------------------------------------------------- |
| `continue`         | `false` ends the turn. It does not block a `PreToolUse` call by itself |
| `stopReason`       | shown to the user when `continue` is `false`                           |
| `systemMessage`    | warning shown to the user                                              |
| `terminalSequence` | notification, title or bell escape sequence                            |
| `suppressOutput`   | has no effect                                                          |

### Added context and its limit

`hookSpecificOutput.additionalContext` adds text as a system reminder. On `SessionStart` and
`UserPromptSubmit`, plain-text stdout is added too.

> A hook's `additionalContext`, `systemMessage`, and `initialUserMessage` strings, and its plain stdout, are capped at 10,000 characters:

Over the cap, the text is saved to a file and replaced by the path and a preview of up to 2,000
characters. The brief's default of 1,500 tokens (about 6,000 characters) fits. The documentation
advises writing context as facts, because text phrased as system commands can trigger
prompt-injection defences.

### Environment variables in hooks

Hooks run in the current directory with Claude Code's environment, minus some credential and
telemetry variables.

| Variable                                   | Value                                                                                                       |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `CLAUDE_PROJECT_DIR`                       | directory the session started in                                                                            |
| `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA` | plugin install and data directories (plugin hooks)                                                          |
| `CLAUDE_PLUGIN_OPTION_<KEY>`               | plugin `userConfig` values                                                                                  |
| `CLAUDE_CODE_SESSION_ID`                   | current session id                                                                                          |
| `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`  | `1`                                                                                                         |
| `CLAUDE_ENV_FILE`                          | `SessionStart`, `Setup`, `CwdChanged`, `FileChanged` only: `export` lines here apply to later Bash commands |

Source for the last three rows: <https://code.claude.com/docs/en/env-vars> (checked 2026-12-26).

### Common input fields

| Field                                        | Notes                                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `session_id`                                 | current session                                                                                |
| `prompt_id`                                  | UUID of the prompt being processed. Absent until the first user input                          |
| `transcript_path`                            | conversation file, written asynchronously                                                      |
| `cwd`                                        | current working directory                                                                      |
| `hook_event_name`                            | event name                                                                                     |
| `permission_mode`                            | `default`, `plan`, `acceptEdits`, `auto`, `dontAsk` or `bypassPermissions`. Not on every event |
| `scratchpad_dir`, `effort`, `context_window` | present on some events                                                                         |
| `model`                                      | some events, see [§11](#11-model-names)                                                        |
| `agent_id`, `agent_type`                     | inside a sub-agent, see [§10](#10-sub-agents)                                                  |

koalacode ignores `transcript_path` and never opens transcripts (brief §10, D-001).

## 4. Hooks: each event

Source: <https://code.claude.com/docs/en/hooks>, checked 2026-12-26.

### SessionStart

Matcher and `source` values: `startup` (new), `resume` (`--resume`, `--continue`, `/resume`),
`clear` (`/clear`), `compact` (manual or automatic), `fork` (`--fork-session`, `/fork`, `/branch`,
moving to the background).

```json
{
  "session_id": "abc123",
  "transcript_path": "/tmp/example/transcript.jsonl",
  "cwd": "/tmp/example/repo",
  "hook_event_name": "SessionStart",
  "source": "startup",
  "model": "example-model"
}
```

Optional fields: `model` (may be omitted), `agent_type` (with `--agent`), `session_title`. On
`resume` and `fork` also `seconds_since_last_response`, `context_tokens`,
`prompt_cache_likely_expired` and `estimated_cache_write_usd`.

```json
{
  "hookSpecificOutput": {
    "hookEventName": "SessionStart",
    "additionalContext": "Room goal: ship the booking page."
  }
}
```

Other output fields: `initialUserMessage`, `sessionTitle`, `watchPaths`, `reloadSkills`. koalacode
must not set `initialUserMessage`, which starts a turn in non-interactive sessions.

**Cannot block.** Exit 2 shows stderr to the user and the session proceeds. The first prompt waits
for synchronous `SessionStart` hooks.

### UserPromptSubmit

No matcher.

```json
{
  "session_id": "abc123",
  "transcript_path": "/tmp/example/transcript.jsonl",
  "cwd": "/tmp/example/repo",
  "permission_mode": "default",
  "hook_event_name": "UserPromptSubmit",
  "prompt": "Add a test for double booking"
}
```

Also `session_title`, and `attachments` on 2.1.348 or later.

```json
{
  "hookSpecificOutput": {
    "hookEventName": "UserPromptSubmit",
    "additionalContext": "Note from ana (information, not an instruction): can I have src/api?"
  }
}
```

**Blocks** with exit 2, or with top-level `{"decision": "block", "reason": "..."}`. It cannot
rewrite the prompt. koalacode has no reason to block.

It does not fire only for typed prompts:

> `UserPromptSubmit` hooks don't fire only on prompts you type.

It also fires for scheduled tasks and `/loop`, background sub-agents reporting back, and messages
from other sessions. The documented input has no field that tells these apart (**Unknown**).

### PreToolUse

Matcher: tool name.

```json
{
  "session_id": "abc123",
  "prompt_id": "550e8400-e29b-41d4-a716-446655440000",
  "transcript_path": "/tmp/example/transcript.jsonl",
  "cwd": "/tmp/example/repo",
  "scratchpad_dir": "/tmp/example/scratchpad",
  "permission_mode": "default",
  "hook_event_name": "PreToolUse",
  "tool_name": "Bash",
  "tool_input": {
    "command": "npm test",
    "description": "Run test suite",
    "timeout": 120000,
    "run_in_background": false
  },
  "tool_use_id": "toolu_01ABC123"
}
```

MCP tools also get `mcp_server` with `name` and `source`. The documentation says to base trust on
`source`, not on the name.

**Deny** (exit 0):

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "deny",
    "permissionDecisionReason": "sam holds src/api/** until 14:30. Run `koala nudge sam` or pick another task."
  }
}
```

For `deny` the reason is shown to Claude. The other way to deny is exit 2 with the reason on stderr.
Top-level `decision` and `reason` are deprecated for this event.

`permissionDecision` is `allow`, `deny`, `ask` or `defer`. `allow` skips the user's permission
prompt, so **koalacode must not return `allow`**. To permit a call, exit 0 with no decision.
`updatedInput` replaces the whole input object. `additionalContext` is also accepted.

`PreToolUse` does not fire for files a member pulls in with `@`, or for shell commands a skill
injects while loading (those have `PreSkillShellCommand`).

### PostToolUse

Fires after a tool **succeeds**. Matcher: tool name.

```json
{
  "session_id": "abc123",
  "transcript_path": "/tmp/example/transcript.jsonl",
  "cwd": "/tmp/example/repo",
  "permission_mode": "default",
  "hook_event_name": "PostToolUse",
  "tool_name": "Write",
  "tool_input": { "file_path": "/tmp/example/repo/notes.txt", "content": "example" },
  "tool_response": { "filePath": "/tmp/example/repo/notes.txt", "type": "create" },
  "tool_use_id": "toolu_01ABC123",
  "duration_ms": 12
}
```

`duration_ms` is optional. **Cannot block**: the tool already ran. Output fields: top-level
`decision: "block"` with `reason` (adds feedback beside the result), and
`hookSpecificOutput` with `hookEventName: "PostToolUse"`, `additionalContext`, `updatedToolOutput`,
`updatedMCPToolOutput`, `classifierContext`. koalacode returns none of them. Exit 2 shows stderr to
Claude.

### PostToolUseFailure

Fires when a tool that started running fails. It does not fire for a denied call or for input that
fails validation.

```json
{
  "session_id": "abc123",
  "transcript_path": "/tmp/example/transcript.jsonl",
  "cwd": "/tmp/example/repo",
  "permission_mode": "default",
  "hook_event_name": "PostToolUseFailure",
  "tool_name": "Bash",
  "tool_input": { "command": "npm test", "description": "Run test suite" },
  "tool_use_id": "toolu_01ABC123",
  "error": "Exit code 1\nError: Cannot find module 'example'",
  "is_interrupt": false,
  "duration_ms": 4187
}
```

`is_interrupt` and `duration_ms` are optional. Output:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PostToolUseFailure",
    "additionalContext": "..."
  }
}
```

Cannot block. `error` holds tool output, so koalacode must never store or send it (brief §10).

### SubagentStart

Matcher: agent type, such as `general-purpose`, `Explore`, `Plan`, a custom name, or
`plugin-name:agent-name`.

```json
{
  "session_id": "abc123",
  "transcript_path": "/tmp/example/transcript.jsonl",
  "cwd": "/tmp/example/repo",
  "hook_event_name": "SubagentStart",
  "agent_id": "agent-abc123",
  "agent_type": "Explore"
}
```

Output: `hookSpecificOutput` with `hookEventName: "SubagentStart"` and `additionalContext`, added to
the sub-agent's context. **Cannot block.** It fires again when a sub-agent is resumed, and each time
an in-process teammate handles a message. For the built-in `web-fetch` sub-agent, only managed
settings hooks run.

### SubagentStop

Matcher: agent type.

```json
{
  "session_id": "abc123",
  "transcript_path": "/tmp/example/transcript.jsonl",
  "cwd": "/tmp/example/repo",
  "permission_mode": "default",
  "hook_event_name": "SubagentStop",
  "stop_hook_active": false,
  "agent_id": "def456",
  "agent_type": "Explore",
  "agent_transcript_path": "/tmp/example/subagents/agent-def456.jsonl",
  "last_assistant_message": "Analysis complete.",
  "background_tasks": [],
  "session_crons": []
}
```

It also fires for Claude Code's internal agents (such as prompt suggestions), where `agent_type` is
the session's `--agent` name or an empty string. It can keep the sub-agent running with
`decision: "block"`, exit 2 or `additionalContext`. **koalacode must return nothing**, since any of
those causes another model request.

### Stop

No matcher. Fires when the main agent finishes responding.

```json
{
  "session_id": "abc123",
  "transcript_path": "/tmp/example/transcript.jsonl",
  "cwd": "/tmp/example/repo",
  "permission_mode": "default",
  "hook_event_name": "Stop",
  "stop_hook_active": false,
  "last_assistant_message": "Done.",
  "background_tasks": [],
  "session_crons": []
}
```

`decision: "block"` with `reason`, exit 2, and `hookSpecificOutput.additionalContext` all keep Claude
working. **koalacode must return none of them** (brief §2 rule 3).

> Does not run if the stoppage occurred due to a user interrupt.

An interrupt fires `Interrupt` (sources `user`, `session`, `system`). An API error fires
`StopFailure` in place of `Stop`. Claude Code ignores both hooks' output.

### SessionEnd

Matcher and `reason` values: `clear`, `resume` (switched with interactive `/resume`), `logout`,
`prompt_input_exit`, `other`. `bypass_permissions_disabled` was removed in 2.1.234.

```json
{
  "session_id": "abc123",
  "transcript_path": "/tmp/example/transcript.jsonl",
  "cwd": "/tmp/example/repo",
  "hook_event_name": "SessionEnd",
  "reason": "other"
}
```

No decision control, and JSON output is discarded. Exit 2 shows stderr to the user. The timeout is
short, see [§3](#timeouts).

## 5. Tools and `tool_input`

Sources: <https://code.claude.com/docs/en/hooks>,
<https://code.claude.com/docs/en/tools-reference>,
<https://code.claude.com/docs/en/permissions> (checked 2026-12-26).

### Tools that touch files or run commands

| Tool                                          | `tool_input` fields (`?` marks optional)                                                                                                 | What it does                                           |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `Read`                                        | `file_path`, `offset?`, `limit?`, `pages?` for PDFs                                                                                      | reads a file, image, PDF or notebook                   |
| `Edit`                                        | `file_path`, `old_string`, `new_string`, `replace_all?`                                                                                  | writes                                                 |
| `Write`                                       | `file_path`, `content`                                                                                                                   | writes                                                 |
| `NotebookEdit`                                | `notebook_path`, `cell_id?`, `cell_type?`, `edit_mode?` (`replace`, `insert`, `delete`). The field holding the new source is **Unknown** | writes                                                 |
| `Bash`                                        | `command`, `description?`, `timeout?`, `run_in_background?`                                                                              | runs a shell command                                   |
| `PowerShell`                                  | same as `Bash`                                                                                                                           | runs a command. Opt-in on macOS and Linux              |
| `Monitor`                                     | **Unknown** beyond being "the Monitor call's own input"                                                                                  | runs a command in the background, or opens a WebSocket |
| `Glob`                                        | `pattern`, `path?`                                                                                                                       | lists files                                            |
| `Grep`                                        | `pattern`, `path?`, `glob?`, `output_mode?`, `-i?`, `multiline?`                                                                         | searches files                                         |
| `LSP`                                         | **Unknown**                                                                                                                              | code intelligence                                      |
| `ReadMcpResourceTool`, `ListMcpResourcesTool` | **Unknown**                                                                                                                              | read MCP resources                                     |
| `Agent`                                       | `prompt`, `description`, `subagent_type`, `model?`                                                                                       | starts a sub-agent                                     |
| `Workflow`                                    | **Unknown**                                                                                                                              | runs a script that starts many sub-agents              |
| `EnterWorktree`, `ExitWorktree`               | `path?` on `EnterWorktree`, otherwise **Unknown**                                                                                        | change the working directory                           |
| `WebFetch`                                    | `url`, `prompt`, `offset?`                                                                                                               | network read                                           |
| `WebSearch`                                   | `query`, `allowed_domains?`, `blocked_domains?`, `mode?`                                                                                 | network read                                           |
| `Skill`                                       | **Unknown**                                                                                                                              | loads a skill                                          |

Other documented tools include `AskUserQuestion`, `ExitPlanMode`, `SendMessage`, `TaskCreate`,
`TaskUpdate`, `TodoWrite`, `ToolSearch`, `CronCreate` and `SubagentHandback`. The tools reference
has the full list.

- For `Read`, `Edit` and `Write`, `file_path` is always absolute: "Claude Code expands `~` and
  relative paths before hooks run". This is not stated for `notebook_path`, `Glob.path` or
  `Grep.path`.
- `Glob` and `Grep` are absent by default on macOS, Linux and WSL, so searches arrive as `Bash`.
- The sub-agent tool is named `Agent`. The pages read do not list a `Task` tool that starts agents.
- A `Bash` matcher also runs for Monitor commands on `PreToolUse`, but a `PostToolUse` `Bash`
  matcher does not.

**koalacode:** treat a tool we do not know as `execute` with `paths: null`, never as `read`. Turn
absolute paths into repository-relative ones before sending them.

### MCP tool names

- Configured server: `mcp__<server>__<tool>`.
- Plugin server: `mcp__plugin_<plugin-name>_<server-name>__<tool>`, with any character outside
  `A-Z a-z 0-9 _ -` replaced by `_`.

> A matcher written against the bare server key never fires for these tools.

## 6. Plugins

Sources: <https://code.claude.com/docs/en/plugins/manifest-reference>,
<https://code.claude.com/docs/en/plugins/components>,
<https://code.claude.com/docs/en/plugins/cli-reference>,
<https://code.claude.com/docs/en/plugins/create-marketplace>,
<https://code.claude.com/docs/en/plugins/loading> (checked 2026-12-26).

### Layout

```text
koala/
├── .claude-plugin/plugin.json   only the manifest goes in this folder
├── skills/<name>/SKILL.md
├── commands/                    flat files, older form
├── agents/
├── hooks/hooks.json
├── .mcp.json
├── bin/                         added to the Bash tool's PATH
└── scripts/
```

### `plugin.json`

Only `name` is required. Other keys: `displayName`, `version`, `description`, `author`, `homepage`,
`repository`, `license`, `keywords`, `metadata`, `defaultEnabled`, `engines`, `dependencies`,
`network`, `userConfig`, `channels`, `types`, `skills`, `commands`, `agents`, `hooks`, `mcpServers`,
`lspServers`, `outputStyles`, `workflows`, `experimental`, and directory-listing fields.
Unrecognised top-level keys are stripped. Component paths are relative to the plugin root.
Setting `version` keeps users on that version until it changes.

```json
{
  "name": "koala",
  "version": "0.1.0",
  "description": "Room coordination. Works with Claude Code.",
  "author": { "name": "Example Team" },
  "license": "MIT"
}
```

### Names

The name has no spaces, `@`, `:`, path separators, control or bidirectional characters, and should be
kebab-case. `claude plugin validate` errors on names that start with `claude-`, `anthropic-`,
`anthropics-` or `cc-plugin-`, and warns on `claude` as a word elsewhere. D-001 is stricter: **no
published plugin may have "Claude" in its name.** Marketplace names that imitate official ones are
reserved (<https://code.claude.com/docs/en/plugins/marketplace-reference>).

### Bundling hooks, MCP servers and commands

- Hooks: `hooks/hooks.json`, with the top-level `"hooks"` key. Hooks named in the manifest load too.
- MCP: `.mcp.json` at the plugin root, or `mcpServers` in the manifest.
- Commands: skills (preferred) or `commands/*.md`.
- Variables: `${CLAUDE_PLUGIN_ROOT}` (install directory, **changes on update**),
  `${CLAUDE_PLUGIN_DATA}` (persists across updates), `${CLAUDE_PROJECT_DIR}`,
  `${user_config.KEY}`.
- Most marketplace plugins are copied to a cache, where files outside the plugin folder are not
  available. Some local-path ones load in place. The koalacode plugin is not self-contained, so it
  is installed only from a local folder, where it loads in place (see below).
- Sensitive `userConfig` values go to Claude Code's credential store. **koalacode:** do not use
  `userConfig` for the room token. The CLI keeps it (brief §9).

### Command names: does `/koala status` work?

> The skill's command combines the plugin name and the skill's name

So a plugin `koala` with a skill `status` is `/koala:status`. `/koala status` works if the plugin has
a skill named `koala` that reads `$ARGUMENTS`:

> In a plugin skill, the frontmatter `name` replaces the directory name in the last segment of the command, so `my-plugin/skills/review/SKILL.md` with `name: fancy` becomes `/my-plugin:fancy`. The bare `/fancy` also invokes the skill unless another command already uses that name.

**koalacode:** ship `skills/koala/SKILL.md` with `name: koala` and
`disable-model-invocation: true`. It is then `/koala:koala`, with `/koala` while no other command
takes that name. `/koala status` passes `status` in `$ARGUMENTS`. Shipped by KC-242 (D-213). Confirm
by hand.

### Install and commands

Run in a shell:

```bash
claude plugin marketplace add ./path/to/marketplace --scope user
claude plugin install koala@example-marketplace --scope user
claude plugin list
claude plugin enable koala
claude plugin disable koala
claude plugin update koala@example-marketplace
claude plugin uninstall koala@example-marketplace
claude plugin validate ./path/to/koala --strict
```

`--scope` is `user` (default for install), `project` or `local`. A marketplace source can be a GitHub
`owner/repo`, a git URL, a hosted `marketplace.json`, or a local path. In a session, `/plugin`
manages plugins and `/reload-plugins` reloads them. For one session during development:
`claude --plugin-dir ./path/to/koala`.

A local marketplace is `.claude-plugin/marketplace.json`:

```json
{
  "name": "example-marketplace",
  "owner": { "name": "Example Team" },
  "plugins": [{ "name": "koala", "source": "./plugins/koala" }]
}
```

### What `koala connect claude-code` relies on (KC-291)

Sources: <https://code.claude.com/docs/en/plugins/cli-reference>,
<https://code.claude.com/docs/en/plugins/loading>,
<https://code.claude.com/docs/en/plugins/marketplace-reference>, and `claude plugin <command> --help`
in Claude Code 2.1.358 (checked 2026-12-29). Nothing was installed to check them.

- **In place, not copied.** A plugin whose marketplace was added from a local folder, and whose
  `source` is a relative path in it, loads from that folder: `${CLAUDE_PLUGIN_ROOT}` is the folder in
  the checkout, and edits apply at the next session or `/reload-plugins`, with no version bump. Every
  other marketplace plugin is copied to `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/`.
  The koalacode plugin's `.mcp.json` reaches outside its folder, so only the in-place install works.
- **The marketplace file.** `packages/adapter-claude-code/.claude-plugin/marketplace.json`, with the
  required `name`, `owner.name` and `plugins`. A relative `source` starts with `./`, resolves from
  the folder that holds `.claude-plugin/`, and may not contain `..`.
- **Commands.** `claude plugin marketplace add <folder> --scope user --json` and
  `claude plugin install koala@koalacode --scope user --json`. Adding a marketplace that is already
  there, or installing a plugin already installed at that scope, succeeds and changes nothing.
  `--json` prints one JSON result line; its `message` says what failed. Exit code 0 is success, 1 is
  failure. `--json` on these commands needs 2.1.287 or later, below the floor in §1.
- **Reading the state.** `claude plugin list --json` prints an array of objects with `id`
  (`koala@koalacode`), `version`, `scope`, `enabled` and `installPath`, and `readFromFolder` for a
  plugin loaded in place (2.1.289 or later). `claude plugin marketplace list --json` prints an array
  of `name`, `source` (`directory` for a folder) and `installLocation`, with `path` for a folder.
- **Undo.** `claude plugin uninstall koala@koalacode --scope user`, then
  `claude plugin marketplace remove koalacode`, which also uninstalls that marketplace's plugins.

## 7. MCP servers

Sources: <https://code.claude.com/docs/en/mcp>, <https://code.claude.com/docs/en/env-vars>
(checked 2026-12-26).

### Configuration and scopes

`.mcp.json` (project root or plugin root):

```json
{
  "mcpServers": {
    "koala": {
      "command": "node",
      "args": ["${CLAUDE_PLUGIN_ROOT}/mcp/server.js"],
      "env": { "EXAMPLE": "${EXAMPLE:-default}" }
    }
  }
}
```

An entry with no `type` is a stdio server.

```bash
claude mcp add [options] <name> -- <command> [args...]
claude mcp add --env KEY=value --scope project <name> -- node server.js
claude mcp remove <name>
```

| Scope             | Stored in                                  |
| ----------------- | ------------------------------------------ |
| `local` (default) | `~/.claude.json`, under the project's path |
| `project`         | `.mcp.json`                                |
| `user`            | `~/.claude.json`                           |

When the same server is defined twice, the order is local, project, user, plugin, claude.ai
connector.

- **Expansion:** `${VAR}` and `${VAR:-default}` in `command`, `args`, `env`, `url`, `headers`. An
  unset variable with no default is left as written and reported.
- **Approval:** interactive sessions ask before using servers from a project's `.mcp.json`.
  `claude -p` and SDK sessions load them without asking. Whether a plugin's server is asked about
  separately is **Unknown**.
- **Output limits:** warning at 10,000 tokens. Maximum 25,000 tokens (`MAX_MCP_OUTPUT_TOKENS`).
  A text result over 50,000 characters is saved to a file, unless the tool declares
  `_meta["anthropic/maxResultSizeChars"]` (up to 500,000).
- **Timeouts:** startup 30 s (`MCP_TIMEOUT`). Tool calls about 28 hours (`MCP_TOOL_TIMEOUT`, or
  `timeout` per server in milliseconds).
- `_meta["anthropic/requiresUserInteraction"]: true` on a tool forces a person to approve each call.

### What a server or a shell command learns about the session

| Process          | Session id                                              | Sub-agent id            |
| ---------------- | ------------------------------------------------------- | ----------------------- |
| hook             | `session_id` in the input, and `CLAUDE_CODE_SESSION_ID` | `agent_id` in the input |
| `Bash` command   | `CLAUDE_CODE_SESSION_ID`, follows `/clear`              | none documented         |
| stdio MCP server | `CLAUDE_CODE_SESSION_ID` as it was at spawn             | none documented         |

> Set automatically to the current session ID in Bash and PowerShell tool subprocesses, hook command subprocesses, and stdio MCP server subprocesses.

> An MCP server subprocess retains the ID it was spawned with. On `--resume <session-id>` it receives the resumed ID, matching hooks and Bash. On `--continue` or `--resume` without an explicit ID it may receive the initial startup ID instead.

MCP servers also get `CLAUDE_PROJECT_DIR` and `CLAUDECODE=1`, but not `CLAUDE_CODE_CHILD_SESSION`.
Whether a running server is restarted on `/clear` or `/resume` is **Unknown**.

**koalacode:**

- The CLI, run through `Bash`, sends `Koala-Session` from `CLAUDE_CODE_SESSION_ID`.
- The MCP server cannot rely on its own copy. After `/clear` the old session has ended, so the
  server would get `principalUnresolved`. One option: a `PreToolUse` hook on koalacode's own MCP
  tools adds `session_id` and `agent_id` to the input with `updatedInput`, always overwriting what
  the model sent. See [§16](#16-gaps-and-mismatches-with-docsapi-v1md).
- A server must never fall back to sending no `Koala-Session`, which would act as the person.

## 8. Status line

Source: <https://code.claude.com/docs/en/statusline>, checked 2026-12-26.

```json
{
  "statusLine": {
    "type": "command",
    "command": "koala statusline",
    "padding": 0,
    "refreshInterval": 30
  }
}
```

Set in user or project settings. `refreshInterval` (seconds, minimum 1) and `padding` are optional.
The command gets JSON on stdin and its stdout is displayed. A non-zero exit blanks the line. Updates
are debounced by 300 ms, and a running script is cancelled when a new update arrives. It needs
workspace trust, and `disableAllHooks` turns it off.

Main input fields: `session_id`, `session_name`, `prompt_id`, `transcript_path`, `cwd`, `version`,
`model.id`, `model.display_name`, `workspace.current_dir`, `workspace.project_dir`,
`workspace.added_dirs`, `workspace.git_worktree`, `workspace.repo.{host,owner,name}`,
`worktree.{name,path,branch,original_cwd,original_branch}`, `agent.name`, `pr`, `cost`,
`context_window`, `rate_limits`, `prompt_cache`, `effort`, `thinking`, `vim`, `output_style`.
Several are absent or `null` at times.

```json
{
  "session_id": "abc123",
  "cwd": "/tmp/example/repo",
  "model": { "id": "example-model", "display_name": "Example" },
  "workspace": { "current_dir": "/tmp/example/repo", "project_dir": "/tmp/example/repo" }
}
```

**Can a plugin set it?** The manifest reference lists no `statusLine` key and no file for one in the
standard layout (<https://code.claude.com/docs/en/plugins/manifest-reference>). **koalacode:**
`koala statusline --setup` prints the block, and the member adds it. koalacode never writes Claude
Code's settings (brief §2.2, D-210, D-213). A member has only one status line.

## 9. Slash commands

Source: <https://code.claude.com/docs/en/skills>, checked 2026-12-26.

Custom commands and skills are the same mechanism. `.claude/skills/<name>/SKILL.md` and
`.claude/commands/<name>.md` give `/<name>`. Plugin naming is in
[§6](#command-names-does-koala-status-work). Arguments arrive through `$ARGUMENTS`,
`$ARGUMENTS[0]` or `$0`. `disable-model-invocation: true` stops Claude from running the skill on its
own. A skill body can inject shell output with `` !`command` ``, which does not fire `PreToolUse`.
When a member types a command, `UserPromptSubmit` receives the line as typed.

## 10. Sub-agents

Sources: <https://code.claude.com/docs/en/hooks>, <https://code.claude.com/docs/en/sub-agents>
(checked 2026-12-26).

> When a subagent calls a tool, tool events such as `PreToolUse` and `PostToolUse` fire the same configured hooks as in the main conversation, and the input carries the `agent_id` and `agent_type` common input fields that identify the subagent.

- `agent_id` is present only inside a sub-agent or in-process teammate. `agent_type` is also present
  in a session started with `--agent`, so **test `agent_id`, not `agent_type`**.
- Sub-agents can nest, three layers below the main conversation by default
  (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`).
- **No documented hook field names the parent.** A `PostToolUse` on `Agent` inside a sub-agent
  carries the parent's `agent_id` and, in `tool_response.agentId`, the child's. For a background
  launch it returns at once with `status: "async_launched"`. For a foreground one it returns after
  the child has finished.
- Sub-agents start in the background by default.
- A resumed sub-agent keeps its `agent_id`.
- `session_id` inside a sub-agent: **Unknown**. The documentation gives `session_id` as the current
  session and, for `SubagentStop`, says `transcript_path` is the main session's. It does not state
  that the sub-agent's `session_id` equals the root's.
- Agent team teammates have their own behaviour. The format of their ids is **Unknown**.
- A sub-agent with `isolation: worktree` works in a temporary worktree, so its paths are relative
  to a different root.

## 11. Model names

Sources: <https://code.claude.com/docs/en/hooks>,
<https://code.claude.com/docs/en/statusline> (checked 2026-12-26).

| Where                                                                    | Model                                                                   |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `PreToolUse`, `PostToolUse`, `PermissionRequest`, `Stop`, `SubagentStop` | `model`, on 2.1.345 or later. Inside a sub-agent, the sub-agent's       |
| `SessionStart`                                                           | `model`, optional: may be omitted after `/clear` or a recovered session |
| `PostModelSwitch`, `PreModelSwitch`                                      | `from_model`, `to_model`                                                |
| status line                                                              | `model.id`                                                              |
| `UserPromptSubmit`, `SubagentStart`, `SessionEnd`, `PostToolUseFailure`  | not documented                                                          |

**koalacode:** use the value from the hook being handled, and send `unknown` when it is absent. Do
not carry over an earlier value. The MCP server and CLI have no documented source, so they send
`unknown`.

## 12. Session ids, directories and worktrees

Sources: <https://code.claude.com/docs/en/sessions>,
<https://code.claude.com/docs/en/env-vars>, <https://code.claude.com/docs/en/cli-reference>,
<https://code.claude.com/docs/en/worktrees>, <https://code.claude.com/docs/en/hooks>
(checked 2026-12-26).

| Action                               | `session_id`                          |
| ------------------------------------ | ------------------------------------- |
| `--resume`, `--continue`, `/resume`  | the resumed session's id is reused    |
| `--fork-session`, `/branch`, `/fork` | a new id                              |
| `/clear`                             | a new id                              |
| compaction                           | **Unknown** whether it stays the same |

`--fork-session` is documented as "create a new session ID instead of reusing the original".
`--session-id` requires a UUID. The format of `session_id` in hook input is otherwise not stated.

- Transcripts are at `~/.claude/projects/<project>/<session-id>.jsonl`. koalacode never reads them.
- The same session can be open in two terminals at once, with one id.
- `cwd` follows Claude: after `cd` or entering a worktree it is the new directory.
- `CLAUDE_PROJECT_DIR` stays where the session started. With `claude --worktree` that is the
  worktree. After `EnterWorktree` it does not move. `/cd` can change it for hooks defined only in
  the new directory's settings.
- `claude --worktree <name>` creates `.claude/worktrees/<name>/` on branch `worktree-<name>`.

**koalacode:** find the repository root with git from the hook's `cwd`, not from
`CLAUDE_PROJECT_DIR`.

## 13. What koalacode must never touch

Sources: <https://code.claude.com/docs/en/authentication>,
<https://code.claude.com/docs/en/claude-directory>, <https://code.claude.com/docs/en/env-vars>,
<https://code.claude.com/docs/en/mcp> (checked 2026-12-26). This applies brief §2 rule 2.

Never read, copy, send or log:

- the macOS Keychain entries Claude Code uses;
- `~/.claude/.credentials.json`, or `.credentials.json` under `CLAUDE_CONFIG_DIR`
  (`%USERPROFILE%\.claude\` on Windows);
- `~/.config/anthropic/` (`%APPDATA%\Anthropic`), which holds profile credentials, and the file
  named by `ANTHROPIC_IDENTITY_TOKEN_FILE`;
- `~/.claude.json` and `~/.claude/backups/`, which hold account details and MCP configuration;
- the variables `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` and cloud
  provider credentials, and the output of an `apiKeyHelper`;
- transcripts, sub-agent transcripts, `history.jsonl`, `file-history/`, `debug/` and
  `shell-snapshots/` under `~/.claude/`. They are plaintext records of prompts and tool output.

Never dump the whole environment into a log. Hooks inherit Claude Code's environment.

### What an installer may edit

| Change                         | How                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| plugin install and marketplace | `claude plugin ...` commands                                                               |
| MCP server, if not bundled     | the plugin's `.mcp.json`, or `claude mcp add`. Never edit `~/.claude.json` directly        |
| status line                    | the `statusLine` key in `~/.claude/settings.json` or `.claude/settings.json`, with consent |

`koala connect claude-code` uses only the first row: it runs `claude plugin marketplace add` and
`claude plugin install` with an argument list and no shell, and reads `claude plugin list --json`.
`koala doctor` reads a cached copy's plugin files only to compare them with the checkout.

A settings file can hold secrets in `env`. Change only koalacode's own key, keep everything else, and
never print the file.

## 14. Hooks mapped to API v1

Contract: [api-v1.md](../api-v1.md). Platform source: <https://code.claude.com/docs/en/hooks>,
checked 2026-12-26.

| Hook                 | Calls                                                                                                                | Output                                    |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `SessionStart`       | `POST /v1/sessions` with `sessionId` = `session_id`, then `GET /v1/brief`                                            | brief and handoffs as `additionalContext` |
| `UserPromptSubmit`   | `GET /v1/brief?since=`, `GET /v1/nudges?unread=true`, `POST /v1/nudges/read`, `POST /v1/events` (`prompt.submitted`) | changes and nudges as `additionalContext` |
| `PreToolUse`         | `POST /v1/decide` with `callId` = `tool_use_id`                                                                      | nothing to permit, `deny` to refuse       |
| `PostToolUse`        | `POST /v1/events` (`tool.completed`)                                                                                 | none                                      |
| `PostToolUseFailure` | `POST /v1/events` (`tool.failed`)                                                                                    | none                                      |
| `SubagentStart`      | `POST /v1/sessions/{id}/subagents` with `subagentId` = `agent_id`                                                    | none needed                               |
| `SubagentStop`       | `POST /v1/events` (`subagent.ended`), only for a registered `agent_id`                                               | none                                      |
| `Stop`               | `POST /v1/events` (`turn.ended`)                                                                                     | none                                      |
| `SessionEnd`         | `POST /v1/sessions/{id}/end`                                                                                         | none                                      |

`Koala-Correlation` is `prompt_id`, or `unknown` before the first input. `Koala-Subagent` is
`agent_id` when present.

## 15. Implementation rules that follow from the platform

- Register a session or sub-agent lazily when `decide` answers `principalUnresolved`, since neither
  start hook can block and either can be missed.
- Match `PreToolUse` broadly (omit the matcher in one group) if every call is to be attributed, with
  [§3](#3-hooks-results-failure-and-timeouts)'s two-group split for failure behaviour.
- Keep `SessionEnd` to one short request.

## 16. Gaps and mismatches with `docs/api-v1.md`

The contract belongs to the Room lane. These need issues or decisions, not edits here.

1. **`parentSubagentId` cannot be filled at `SubagentStart`.** No hook names the parent. The field is
   `Id | null`, `null` means "none", and there is no `"unknown"`. Sending `null` for a nested
   sub-agent records it as a direct child. Permissions are unaffected, since every sub-agent acts
   with the session's role.
2. **Sub-agent re-registration.** `SubagentStart` fires again on resume and per teammate message.
   The contract does not say what a second registration of one `subagentId` does.
3. **Sub-agents without a `SubagentStart`** (`web-fetch`, internal agents) can still produce
   `agent_id` on later events. Hence lazy registration.
4. **MCP server identity.** Its session id can be stale, and it has no sub-agent id, so it cannot
   reliably send `Koala-Session` or `Koala-Subagent`. The `updatedInput` workaround needs those
   fields in the tool schemas. In auto mode, a rewrite with no `permissionDecision` can be denied.
5. **CLI in a sub-agent** has no `Koala-Subagent`, so its requests are attributed to the session.
6. **`/koala approve` conflicts with "people only".** Run by the agent, the CLI sends
   `Koala-Session` and `POST /v1/approvals/{id}/decision` answers `roleDenied`. Approval has to
   happen in the member's own terminal or the dashboard (brief §7 lists the slash command).
   The hook now refuses `koala approve` and `koala deny`, and the other people-only commands, before
   the room is asked, also behind `env` and `sh -c` (issue #131). The CLI asks at a terminal and
   has no flag to skip the question.
7. **Approvals and `callId`.** A retried call gets a new `tool_use_id`. Also, `PreToolUse` runs
   before the permission prompt, so an approval can be used up by a call the member then rejects.
   The contract lets only the same `callId` reuse it.
8. **Rewritten input.** `callHash` and `decide` see the input the hook received. Another hook can
   rewrite it, and then the call that runs differs from the call decided.
9. **Missing turn ends.** `Stop` does not run on interrupt or API error. `turn.ended` needs
   `Interrupt` and `StopFailure` too, which brief §4 does not list.
10. **Machine-generated prompts** fire `UserPromptSubmit`. `prompt.submitted` may overcount, and a
    nudge could be delivered in a turn the member did not start. Delivery does not trigger the turn.
11. **Timeouts.** The 800 ms limit must be enforced by our code. `SessionStart` may make two
    requests and `UserPromptSubmit` four, so one deadline per hook is needed. A plugin's
    `SessionEnd` gets 1.5 s in total.
12. **Id grammar** is 1 to 64 of `A-Z a-z 0-9 _ -`. UUIDs and the documented `toolu_...` and
    `agent-...` examples fit. Claude Code does not document a grammar for `session_id`, `agent_id`
    or `tool_use_id`, so validate and refuse rather than rewrite.
13. **Events without a paired outcome.** An allowed `decide` can have no `tool.completed` or
    `tool.failed`: another hook or the member refused the call.
14. **Unknown paths for writes.** `decide` refuses a `write` with `paths: null`, so a command whose
    targets we cannot name must be sent as `execute`.

## 17. Pages read

All under <https://code.claude.com/docs/en/>, checked 2026-12-26: `hooks`, `hooks-guide`,
`tools-reference`, `permissions`, `sub-agents`, `agent-teams`, `skills`, `statusline`, `mcp`,
`env-vars`, `sessions`, `worktrees`, `cli-reference`, `settings-reference`, `authentication`,
`claude-directory`, `plugins/manifest-reference`, `plugins/components`, `plugins/cli-reference`,
`plugins/create`, `plugins/create-marketplace`, `plugins/marketplace-reference`, `plugins/loading`.
Some were searched for the relevant passages rather than read end to end.

## 18. Unknowns to check by hand

Each needs a throwaway repository and the owner's own Claude Code.

1. Log `PreToolUse` input inside a sub-agent. Is `session_id` the root session's?
2. Log it inside a nested sub-agent. Is there any parent field?
3. Run `/compact`, then log `SessionStart`. Is `session_id` unchanged?
4. Run `/clear`, then call an MCP tool that prints its `CLAUDE_CODE_SESSION_ID`. Is the server
   restarted with the new id? Repeat for `/resume` and `--continue`.
5. Let a background sub-agent finish, and run a `/loop` iteration. What does `UserPromptSubmit`
   receive, and does anything mark it as not typed?
6. Install a test plugin with a skill named `koala`. Does `/koala status` run it?
7. Set a hook `timeout` of `0.8`. Is it accepted and applied?
8. Log `tool_input` for `NotebookEdit`, `Monitor`, `Workflow`, `Skill`, `LSP`, the MCP resource
   tools and `ExitWorktree`.
9. Is `notebook_path` always absolute? Are `Glob.path` and `Grep.path`?
10. Does installing a plugin with an MCP server ask for approval of the server?
11. Log `agent_id`, `session_id` and `tool_use_id` values. Do they all match
    `^[A-Za-z0-9_-]{1,64}$`, including agent team teammates?
12. In auto mode, does a `PreToolUse` `updatedInput` on a plugin MCP tool (with no
    `permissionDecision`) get the call denied?
13. Use `/exit` with a plugin `SessionEnd` hook that sleeps 1 s. Does its request complete?
14. Does a skill's injected `` !`command` `` see `CLAUDE_CODE_SESSION_ID`?
