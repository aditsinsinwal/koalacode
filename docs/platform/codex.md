# Codex platform notes (KC-204)

For the local Codex CLI adapter. **All linked pages and schemas accessed 2026-12-26 UTC.**
[Hooks][H] describes runtime behavior. The [command schemas][S] linked there specify wire fields.
The hooks page warns that schemas on `main` may include fields that are not in the current
release, so the adapter must work when a field listed only in a schema is absent. Adapter actions
follow the [v1 contract](../api-v1.md) and [brief §§2, 4, 5, 7, 8, 12](../brief.md). Rules for the
adapter that OpenAI does not state are koalacode's own, and the decision records linked at the end
are proposals that the owner has not approved.

**Gate at PreToolUse.** It is a guardrail with gaps, not a complete boundary. An unsupported reply
field marks the hook failed and the call continues. What a local command hook does on timeout or
on an exit code other than 0 and 2 is **Unknown**. Assume the call can proceed. So the adapter
enforces the 800 ms hook deadline itself (brief §8) and answers by `failMode` before Codex's own
`timeout`. PostToolUse cannot undo a call. These notes assume local execution. Cloud orchestration
supports global MCP hooks only, and no command hooks or `SessionEnd`. Its statement that a
`PreToolUse` error, timeout or malformed reply can let a tool run is about those MCP hooks.
[Hooks][H]

## Installing KC-221 and differences from Claude Code

`koala connect codex` (KC-292, [D-211](../decisions/D-211-connect-codex.md)) does the two merges
below for the project at the git top level, after asking, and prints the rest as next steps. It
never starts Codex. By hand:
with the workspace executables on PATH, merge the [hook template](../../packages/adapter-codex/templates/hooks.json)
into the trusted project's `.codex/hooks.json` and the [MCP template](../../packages/adapter-codex/templates/config.toml)
into `.codex/config.toml`. Review the commands in `/hooks`. Keep the server name
`koalacode` and use interactive approvals with `approvals_reviewer = "user"`.
Before deployment, check manually that an identity rewrite still prompts the member for stored text.

- The command takes the installed event name and checks it against stdin. Codex requires
  non-empty strings for `turn_id` outside session start/end and `tool_use_id` on pre/post
  events. If core refuses a turn ID, requests omit it and events report `unknown`.
  A refused tool ID gets a random replacement. Malformed pre hooks block even reads. Other
  malformed hooks are silent. Session starts include fork and compact. A missing model
  leaves the header absent. Hook state is separate from Claude Code.
- Every MCP call passes through the room gate, including this server's tools. Known read
  tools on this server count as reads. Only `mcp__koalacode__` calls receive the identity
  rewrite and its required explicit allow. Shell invocations of `koala` or `koalacode`
  are refused. The guard checks command names, including paths and `env` or `npx` prefixes.
  Use MCP for agent work.
  Members use their own terminal for status and handoffs. There is no plugin command
  menu, room footer or agent-drafted handoff.
- A named child registers before its first gated call. A refusal blocks the call.
  An unreachable room applies the same failMode as for the root, including identity
  rewriting on allowed koalacode MCP calls. All children use the session
  as root, including nested workers. A missing child ID on a tool call looks like the
  root. No timing or transcript heuristic supplies a parent.
- Patch headers for adds, updates, moves and deletions supply write paths. A deletion
  also requests destructive approval. Local and unspecified targets follow filesystem links.
  For remote targets, the adapter resolves the session directory first and places target
  paths lexically without reading them.
- PermissionRequest makes a single status check and never approves. An unknown outage
  policy leaves this prompt to Codex, while the pre gate defaults to closed.
- There is no separate failure hook. The Bash parser accepts a nonnegative safe integer
  `tool_response.exit_code` (zero succeeds). MCP accepts a boolean `tool_response.isError`
  (true fails). These are conditional parsers, not guarantees that Codex supplies those
  fields. Plain output, the captured examples, patch responses and other unconfirmed
  results produce no outcome. Confirmed outcomes use the shared offline queue in open mode.
- Stops are provisional. A later same-turn root hook or further child activity cancels
  the corresponding stop. The next distinct root turn or session end reports pending
  stops with their original event IDs, model and correlation. A permission check leaves
  reporting to the next regular hook. Interrupt ends a turn immediately. SessionEnd
  requests pending leases, as in Claude Code.

## Installation and coverage

Local Codex loads system `/etc/codex/hooks.json` on Unix, user `$CODEX_HOME/hooks.json`
and trusted project `.codex/hooks.json` layers from project root through the working directory.
In a linked git worktree, a project layer can read hooks from the corresponding directory in the
main checkout, so a task worktree may not run its own copy.
Inline `[hooks]` in config.toml also loads. Matching commands run concurrently across sources.
Install once with consent. Review changed or new non-managed definitions with `/hooks` or
Codex skips them. A plugin update that changes a bundled script also needs a new review.
Managed definitions are trusted by policy. koalacode never uses
`--dangerously-bypass-hook-trust`. [Hooks][H]

Hooks do not run if `[features] hooks = false` is set. An administrator can force this in
`requirements.toml`, or set `allow_managed_hooks_only = true`, which skips user, project, session
and plugin hooks. `koala doctor` should report both where it can read them. Installers edit only
the hook and MCP config that koalacode owns, never anyone else's entries or an auth file
(brief §2). [Hooks][H]

Example configuration with a placeholder executable. Omit the regex matcher, use an empty
string or use `*` for all occurrences. Keep decisions synchronous. Handler `timeout` counts
seconds and defaults to 600 for the events below except SessionEnd and Interrupt (default 1,
maximum 3). SessionEnd is always synchronous. [Hooks][H]

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [{ "type": "command", "command": "<adapter>", "timeout": 3 }]
      }
    ]
  }
}
```

Commands run in the session working directory. Plugin commands get `PLUGIN_ROOT` (install),
`PLUGIN_DATA` (writable) and compatibility names `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`.
Identity variables for standalone hooks are **Unknown**. Use stdin. [Hooks][H]

Shell and unified exec match `Bash`. Polling via `write_stdin` may deliver the original post
event without another pre event. Patch calls match `apply_patch`, `Edit` or `Write` and
report `apply_patch`. Model-invoked MCP tools use names like `mcp__fs__read`. Most local
functions match by name (`spawn_agent` also matches `Agent`). Hosted tools, direct MCP App
calls and some specialized paths escape pre/post coverage. [Hooks][H]

## Identity and privacy

- [Hooks][H] and [schemas][S] give an opaque `session_id`, session `cwd`, nullable
  `transcript_path` and, for turn events, `turn_id`. No separate transcript ID is specified
  (**Unknown**). The transcript format can change. Never open it or send paths to the room.
  The active model slug is `model` on every input below except SessionEnd. Use the actual
  value for `Koala-Model`, otherwise leave it absent (v1 records `unknown`).
- Subagent lifecycle hooks give the parent session in `session_id` and the child in
  `agent_id`. Keep a local map from each child to its registered session. Prompt,
  permission and pre/post inputs optionally include strings `agent_id` and `agent_type`.
  A guaranteed nested join from parent session to parent agent is **Unknown**. Never
  parse IDs or derive parentage from paths, type or timing. [Hooks][H] [Schemas][S]
- Under [v1 headers](../api-v1.md#headers), hooks send `Koala-Client: codex`, version 1.0,
  root `Koala-Session`, registered child `Koala-Subagent` when acting as that child and
  one `Koala-Correlation` per prompt. Fail unresolved attribution with `principalUnresolved`.
  Never fall back to a human. Validate strictly without coercion. Keep raw prompts, messages,
  tool arguments, outputs and machine paths out of storage, logs and requests.
- [OpenAI authentication](https://learn.chatgpt.com/docs/auth) documents
  `$CODEX_HOME/auth.json` and OS credential storage. Under [repository rules](../../AGENTS.md),
  never inspect, copy, modify, persist, log or transmit those files, keychain entries,
  ChatGPT or Claude credentials, tokens, keys or cookies. Keep room authentication separate.
  Never call a model or auth host, proxy requests or trigger unattended turns.

## Agent identity outside hooks

A request without `Koala-Session` counts as the person ([api-v1](../api-v1.md#headers), "Who is
acting"). Anything an agent runs must therefore send the session id or refuse.

### MCP server

This describes `packages/mcp/src/server.ts` on `main`. Under Codex it needs
`KOALA_CLIENT=codex`, and it takes the session id **only** from the `koala_session_id` tool
argument. It takes the sub-agent from `koala_subagent_id`. It ignores Claude Code's session
variable, which a Codex process can inherit. Without a valid id every tool call fails with
`principalUnresolved`, and the server never acts as the person. So:

1. The MCP config sets `KOALA_CLIENT=codex` (see [MCP and CLI](#mcp-and-cli)).
2. For koalacode's own tools (`mcp__koalacode__<tool>` when the server is named `koalacode`),
   PreToolUse first decides as for any call. If it does not deny, it returns
   `permissionDecision: "allow"` with `updatedInput`. `updatedInput` replaces the whole arguments
   object, so copy the other arguments unchanged. Always overwrite `koala_session_id` with the
   hook's `session_id`. Set `koala_subagent_id` from `agent_id` only for a sub-agent call, and
   otherwise delete any value the model sent. [Hooks][H]

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "allow",
    "updatedInput": { "title": "Add tests", "koala_session_id": "s1" }
  }
}
```

**Unknown**, to be checked by hand before this ships:

- Whether that `allow` skips the MCP approval prompt set below. If it does, the member does not
  approve stored text, and this method cannot be used as it stands.
- Which rewrite wins if another matching hook also returns `updatedInput`.
- Whether every sub-agent tool call carries `agent_id`. It is optional in the PreToolUse
  [schema][S] and absent from that event's field table on the hooks page. A sub-agent call without
  it cannot be told from a root call and would be attributed to the session.

If the hook is untrusted, disabled or times out, no rewrite happens. The call then fails for lack
of an id, or carries whatever id the model typed. The room refuses an unknown or another member's
session, but this is a guardrail, not a security boundary.

The server offers only the tools a viewer may use until it learns the member's role from a first
tool call, because `tools/list` carries no session id. It then sends
`notifications/tools/list_changed`. Whether Codex honours that notification is **Unknown**. If it
does not, the write tools may never appear.

The server refuses `post_handoff` under Codex with `roleDenied` (`person-only`), because only
Claude Code is known to make the member approve the exact text. An agent-drafted handoff therefore
has no working path from Codex today. The member writes the handoff themselves.

### `koala` run by the agent

The [hooks][H] and [environment variables][E] pages document no variable that gives a shell
command or an MCP server the Codex session id (**Unknown**). `env` and `env_vars` in MCP config
only set or forward values that already exist. [MCP][M] So an agent-run `koala` command that would
talk to the room as an agent **must refuse**, and the agent uses the MCP tools instead. The adapter's
PreToolUse denies shell commands that run `koala` and names the MCP tool to use. A people-only
command such as `koala approve` is denied first, as in Claude Code, with a sentence saying a person
must run it in their own terminal, also behind `env`, `timeout`, `sh -c` and other wrappers
(issue #131). Matching command text is a guardrail that an alias or script can get around.

Unverified lead from source code, not from documentation:
[`exec_env.rs` at `rust-v0.180.0`](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/exec_env.rs)
injects `CODEX_THREAD_ID` and `CODEX_SESSION_ID` into shell environments. How they relate to the
hook's `session_id` is **Unknown**, so never send either as `Koala-Session`. The CLI may treat
their presence as a reason to refuse. Their absence does not show that a person is typing. The hook checks the command text before execution.

Each pair shows one complete synthetic stdin object followed by a supported stdout reply
at exit 0. Empty stdout at exit 0 also succeeds. Schema links include optional fields.
Runtime support can be narrower than schema acceptance. [Hooks][H]

SessionStart, UserPromptSubmit, SubagentStop and Stop accept
`{"continue":true,"stopReason":"optional","systemMessage":"optional","suppressOutput":false}`.
The message warns the user. False continuation marks the hook stopped. Suppression is
unimplemented. SubagentStart accepts a message and context but cannot prevent startup.
For prompt, session start and child start, plain stdout also adds developer context.
Keep context short because Codex can save oversized output to disk (roughly 2,500 tokens
by default, configurable with `additionalContextLimit`). [Hooks][H]

### SessionStart

[Behavior][H] ·
[input](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/session-start.command.input.schema.json)
[output](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/session-start.command.output.schema.json)

Matcher — source. For startup, resume, clear, compact or fork, use `POST /v1/sessions` with the supplied sessionId, client and model, plus `worktree` (the folder name, never a path) and `branch`, both read from local git in `cwd`. No hook field supplies either. Send `null` for one that git cannot give. Reusing an ID resumes it. Fetch `GET /v1/brief` and retain its cursor. Compact can occur mid-turn.

```json
{
  "hook_event_name": "SessionStart",
  "session_id": "s1",
  "cwd": "<cwd>",
  "model": "<model>",
  "permission_mode": "default",
  "transcript_path": null,
  "source": "startup"
}
```

```json
{
  "hookSpecificOutput": {
    "hookEventName": "SessionStart",
    "additionalContext": "Room brief."
  }
}
```

### UserPromptSubmit

[Behavior][H] ·
[input](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/user-prompt-submit.command.input.schema.json)
[output](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/user-prompt-submit.command.output.schema.json)

Matcher — ignored. Record `prompt.submitted` via `POST /v1/events`. Combine `GET /v1/brief?since=<cursor>` with `GET /v1/nudges?unread=true` as untrusted data. Use `POST /v1/nudges/read` for delivered IDs only. Never trigger a turn. To reject a prompt use `{"decision":"block","reason":"Remove sensitive text and retry."}` or exit 2 with the reason on stderr.

```json
{
  "hook_event_name": "UserPromptSubmit",
  "session_id": "s1",
  "cwd": "<cwd>",
  "model": "<model>",
  "permission_mode": "default",
  "transcript_path": null,
  "turn_id": "t1",
  "prompt": "Review."
}
```

```json
{
  "hookSpecificOutput": {
    "hookEventName": "UserPromptSubmit",
    "additionalContext": "Brief changes and unread nudges."
  }
}
```

### PreToolUse

[Behavior][H] ·
[input](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/pre-tool-use.command.input.schema.json)
[output](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/pre-tool-use.command.output.schema.json)

Matcher — tool_name and aliases. Call `POST /v1/decide` with tool_use_id as callId, salted callHash, toolName, locally classified action, repo-relative paths, outsideRepo, destructive and lease fences. Check decision even on HTTP 200. On deny combine error.message and error.next as below. On allow return no output, except for koalacode's own MCP tools (see [Agent identity](#agent-identity-outside-hooks)). If the room does not answer within the deadline, apply `failMode`.

```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "s1",
  "cwd": "<cwd>",
  "model": "<model>",
  "permission_mode": "default",
  "transcript_path": null,
  "turn_id": "t1",
  "tool_name": "Bash",
  "tool_input": {
    "command": "echo ok"
  },
  "tool_use_id": "c1"
}
```

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "deny",
    "permissionDecisionReason": "A lease is required. Claim the path first."
  }
}
```

### PermissionRequest

[Behavior][H] ·
[input](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/permission-request.command.input.schema.json)
[output](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/permission-request.command.output.schema.json)

Matcher — tool_name and aliases. Only fires for approval requests, such as a shell escalation or managed-network approval. The input has **no call id**, and no documented way pairs it with its PreToolUse call (**Unknown**). PreToolUse is the gate.

- **The room check.** One read, `GET /v1/status` with `Koala-Session`, within the 800 ms deadline.
- **Default: abstain.** Exit 0 with no output, and Codex runs its normal approval flow. Never deny only because the request cannot be paired.
- **Deny** only when the room explicitly refuses (for example the room check returns `principalUnresolved`), or when the room is unreachable within 800 ms and `failMode` requires it: `closed` denies, `open-reads` denies edits and commands and abstains on reads, `open` abstains and logs locally for later sync. `failMode` comes from the session response. If none was ever received it is unknown, so abstain and let the member decide.
- Do not call `POST /v1/decide` here without the original `callId`, which would count the call twice.
- Never return `allow`. It would skip the member's prompt.

Any matching hook's `deny` wins. Do not return `updatedInput`, `updatedPermissions` or `interrupt`, which fail closed. Optional `tool_input.description` is a string or null. [Hooks][H]

```json
{
  "hook_event_name": "PermissionRequest",
  "session_id": "s1",
  "cwd": "<cwd>",
  "model": "<model>",
  "permission_mode": "default",
  "transcript_path": null,
  "turn_id": "t1",
  "tool_name": "Bash",
  "tool_input": {
    "command": "echo ok"
  }
}
```

When a denial applies:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PermissionRequest",
    "decision": {
      "behavior": "deny",
      "message": "The room does not know this session. Start a new session in this folder."
    }
  }
}
```

### PostToolUse

[Behavior][H] ·
[input](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/post-tool-use.command.input.schema.json)
[output](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/post-tool-use.command.output.schema.json)

Matcher — tool_name and aliases. Send `tool.completed` or `tool.failed` via `POST /v1/events`, with `tool_use_id` as callId, only when a tested parser for that tool confirms the result. Otherwise send neither. Bash nonzero exits also fire this hook. A universal success discriminator is **Unknown**. Both tool_input and tool_response are arbitrary JSON. Bash and patch inputs use command, MCP inputs carry arguments.

```json
{
  "hook_event_name": "PostToolUse",
  "session_id": "s1",
  "cwd": "<cwd>",
  "model": "<model>",
  "permission_mode": "default",
  "transcript_path": null,
  "turn_id": "t1",
  "tool_name": "Bash",
  "tool_input": {
    "command": "echo ok"
  },
  "tool_response": "ok",
  "tool_use_id": "c1"
}
```

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PostToolUse",
    "additionalContext": "Result reviewed."
  }
}
```

### SubagentStart

[Behavior][H] ·
[input](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/subagent-start.command.input.schema.json)
[output](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/subagent-start.command.output.schema.json)

Matcher — agent_type. Use `POST /v1/sessions/{id}/subagents` under the resolved root with subagentId from agent_id and `parentSubagentId: null`. No SubagentStart field says whether the child is nested, and the contract defines null as "the session started it, or the client can't tell". Nested sub-agents are therefore not distinguishable.

```json
{
  "hook_event_name": "SubagentStart",
  "session_id": "s1",
  "cwd": "<cwd>",
  "model": "<model>",
  "permission_mode": "default",
  "transcript_path": null,
  "turn_id": "t1",
  "agent_id": "a1",
  "agent_type": "worker"
}
```

```json
{
  "hookSpecificOutput": {
    "hookEventName": "SubagentStart",
    "additionalContext": "Room constraints apply."
  }
}
```

### SubagentStop

[Behavior][H] ·
[input](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/subagent-stop.command.input.schema.json)
[output](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/subagent-stop.command.output.schema.json)

Matcher — agent_type. Another matching hook can continue the sub-agent, and this hook cannot see that, so hold the stop locally. Record `subagent.ended` via `POST /v1/events` at the next root turn or SessionEnd, provided no later hook with that `agent_id` has arrived. No documented signal confirms the end, so this is a heuristic. Do not end the root.

```json
{
  "hook_event_name": "SubagentStop",
  "session_id": "s1",
  "cwd": "<cwd>",
  "model": "<model>",
  "permission_mode": "default",
  "transcript_path": null,
  "turn_id": "t1",
  "agent_id": "a1",
  "agent_type": "worker",
  "agent_transcript_path": null,
  "last_assistant_message": null,
  "stop_hook_active": false
}
```

```json
{}
```

### Stop

[Behavior][H] ·
[input](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/stop.command.input.schema.json)
[output](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/stop.command.output.schema.json)

Matcher — ignored. Stop does not show that the turn is over, because this or another Stop hook can continue it. Hold the `turn_id` locally. Treat it as ended, and record `turn.ended` via `POST /v1/events` with the original turn correlation, when a later root hook (no `agent_id`) carries a different `turn_id`, or at SessionEnd. Whether a continuation keeps the `turn_id` is **Unknown**; a later hook with the same one means the turn is still running. A prompt may have no `turn.ended` (api-v1). Keep the session and leases open. The pending record holds the Stop time locally. API v1 requires empty `turn.ended` data and timestamps receipt, so it cannot carry that time.

```json
{
  "hook_event_name": "Stop",
  "session_id": "s1",
  "cwd": "<cwd>",
  "model": "<model>",
  "permission_mode": "default",
  "transcript_path": null,
  "turn_id": "t1",
  "last_assistant_message": null,
  "stop_hook_active": false
}
```

```json
{}
```

### Interrupt

[Behavior][H] ·
[input](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/interrupt.command.input.schema.json)
[output](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/interrupt.command.output.schema.json)

Matcher — ignored. Fires when an active main-thread turn is interrupted, not for idle threads or sub-agents. Record `turn.ended` via `POST /v1/events` for that `turn_id`. It cannot prevent the interrupt or restart the turn. Exit 0 with no output, or JSON with an optional `systemMessage`. Plain text is invalid. The timeout defaults to 1 second, maximum 3. Brief §4 does not list this event.

```json
{
  "hook_event_name": "Interrupt",
  "session_id": "s1",
  "cwd": "<cwd>",
  "model": "<model>",
  "permission_mode": "default",
  "transcript_path": null,
  "turn_id": "t1"
}
```

```json
{}
```

### SessionEnd

[Behavior][H] ·
[input](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/session-end.command.input.schema.json)

Matcher — reason. For the main thread only, call `POST /v1/sessions/{id}/end` with leases set to release or pending according to room policy. The latter reserves them for 30 minutes. Current reason is other. Normal close, archive or delete of an open conversation, or 30 minutes idle with no client open can trigger this advisory event. Exit 0 with empty stdout. No JSON response can keep it open.

```json
{
  "hook_event_name": "SessionEnd",
  "session_id": "s1",
  "cwd": "<cwd>",
  "transcript_path": null,
  "reason": "other"
}
```

## Response rules that affect enforcement

- **PreToolUse** also accepts `{"decision":"block","reason":"Check the lease."}` or exit
  2 with stderr. For context only, use
  `{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"Lease checked."}}`.
  Both pre and permission hooks ignore plain stdout and support systemMessage. Avoid
  continue, stopReason and suppressOutput on both. Unsupported pre replies such as
  permissionDecision ask let the call continue. The only rewrite koalacode makes is setting
  its two session arguments on its own MCP tools ([Agent identity](#agent-identity-outside-hooks)).
  It never rewrites anything else. The `allow` that a rewrite requires must not be used to approve
  on the member's behalf.
  [Hooks][H]
- On pre/post, optional string parent_tool_use_id identifies an outer shell call for
  intercepted patches. Optional workspace_cwd is a string, workspace_roots a string array
  (also optional on both stop events). Skip target filesystem reads when
  `tool_target_is_remote` is explicitly true. Otherwise use the shared link-aware resolver.
  Pre review_only true means no execution or post event.
  [Schemas][S]
- **PostToolUse** accepts `{"decision":"block","reason":"Review the result."}` or
  exit 2 with stderr to replace the result with feedback. A false continue with stopReason
  also replaces the result. Neither reverses side effects. [Hooks][H]
- **Both stop hooks** require JSON for nonempty successful output. Never emit
  `{"decision":"block","reason":"Continue."}` or exit 2 with a continuation reason on
  stderr. Both request continuation, even creating a new prompt for Stop.
  stop_hook_active indicates a previous continuation. A matching
  `{"continue":false}` takes priority over continuation. [Hooks][H]

## MCP and CLI

[MCP][M] documents user `config.toml` and trusted project `.codex/config.toml`, with one
`[mcp_servers.<name>]` table per server. Use the installed workspace executable.

```toml
[mcp_servers.koalacode]
command = "koalacode-mcp"
args = []

[mcp_servers.koalacode.env]
KOALA_CLIENT = "codex"

[mcp_servers.koalacode.tools.post_handoff]
approval_mode = "prompt"

[mcp_servers.koalacode.tools.send_nudge]
approval_mode = "prompt"

[mcp_servers.koalacode.tools.create_task]
approval_mode = "prompt"

[mcp_servers.koalacode.tools.record_decision]
approval_mode = "prompt"

[mcp_servers.koalacode.tools.set_goal]
approval_mode = "prompt"
```

The command form sets the variable with `--env`. It does not set approval modes, so add those
tables to `config.toml`. [Commands][D]

```sh
codex mcp add koalacode --env KOALA_CLIENT=codex -- koalacode-mcp
```

Keep the room token out of this config. `env_vars` names variables to allow and forward.
[MCP][M]

### Tool approval

- `default_tools_approval_mode` sets the server's default and
  `tools.<tool>.approval_mode` overrides it. The values are `auto`, `prompt`, `writes` and
  `approve`. `writes` prompts for tools not marked read-only. [MCP][M] [Configuration][C]
- The five tools above store text a member is answerable for, so they use `prompt`. The default
  mode when neither key is set, and what `auto` does, are **Unknown**.
- A tool that advertises a destructive annotation always requires approval, unless it also
  advertises a read annotation. [Approvals][A] koalacode's server sends no annotations, so under
  `writes` its read tools would prompt too. It sends `_meta`
  `anthropic/requiresUserInteraction` on those five; no page read says Codex honours it.
- With `approvals_reviewer = "auto_review"` and an interactive approval policy, a reviewer agent
  can answer MCP approval prompts instead of the member. Member approval of stored text needs
  `approvals_reviewer = "user"`, the CLI default. [Auto-review][R] [Configuration][C]
- With `approval_policy = "never"`, Codex sends no interactive requests to the reviewer. Full
  access and `--yolo` can avoid creating approval requests. [Auto-review][R] Whether a `prompt`
  tool then runs, fails or asks under `never` or full bypass is **Unknown**. Do not rely on the
  prompt in those modes.

### Commands and status

[CLI commands][D] include `/hooks`, `/mcp`, `/status`, `/skills` and
`/statusline model project-name`. [Custom prompts][P] (`/prompts:<name>`) are deprecated in
favour of [skills][K], and koalacode does not add either in v1. [Configuration][C] defines
`tui.status_line` as an ordered list of footer item IDs. No page read documents a
command-backed status line item, or a way to register `/koala`. Both are **Unknown**. The member
uses `koala status` in their own terminal for room state (brief §7); the agent uses the
`room_status` MCP tool.

[H]: https://learn.chatgpt.com/docs/hooks
[M]: https://learn.chatgpt.com/docs/extend/mcp?surface=cli
[C]: https://learn.chatgpt.com/docs/config-file/config-reference
[A]: https://learn.chatgpt.com/docs/agent-approvals-security
[R]: https://learn.chatgpt.com/docs/sandboxing/auto-review
[E]: https://learn.chatgpt.com/docs/config-file/environment-variables
[D]: https://learn.chatgpt.com/docs/developer-commands?surface=cli
[P]: https://learn.chatgpt.com/docs/custom-prompts
[K]: https://learn.chatgpt.com/docs/build-skills
[S]: https://github.com/openai/codex/tree/main/codex-rs/hooks/schema/generated

## Questions for the owner

These are proposals by the Clients lane. **The owner has not approved any of them.**

1. [Session identity (D-204, Proposed)](../decisions/D-204-codex-session-identity.md): take the
   session from hook `session_id` and hand it to koalacode's MCP tools by rewriting two arguments?
2. [Sub-agent attribution (D-205, Proposed)](../decisions/D-205-codex-subagent-attribution.md):
   register sub-agents under the hook's session without nesting?
3. [Permission requests (D-206, Proposed)](../decisions/D-206-codex-permission-requests.md):
   leave the native prompt to run and deny only on a room refusal or `failMode`?
4. [Tool outcomes (D-207, Proposed)](../decisions/D-207-codex-tool-outcomes.md): report an outcome
   only when a tested parser confirms it?
5. [Room interface (D-208, Proposed)](../decisions/D-208-codex-room-interface.md): ship the CLI and
   MCP tools only in v1?
