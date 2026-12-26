# Codex platform notes (KC-204)

For the local Codex CLI adapter. **All linked sources and examples checked 2026-12-26 UTC.**
[Hooks][H] describes runtime behavior. The [command schemas][S] linked there specify wire fields.
Each event below links its exact schemas. Adapter actions follow the
[v1 contract](../api-v1.md) and [brief §§2, 4, 5, 7, 12](../brief.md).

**Gate at PreToolUse.** A timeout, error or malformed reply can let a call proceed.
PostToolUse cannot undo it. Stop can request another turn. Only SessionEnd signals root
cleanup. Cloud orchestration supports global MCP hooks only, excluding SessionEnd and local
command hooks. These notes assume local execution. [Hooks][H]

## Installation and coverage

Local Codex loads system `/etc/codex/hooks.json` on Unix, user `$CODEX_HOME/hooks.json`
and trusted project `.codex/hooks.json` layers from project root through the working directory.
Inline `[hooks]` in config.toml also loads. Matching commands run concurrently across sources.
Install once with consent. Review changed or new non-managed definitions with `/hooks` or
Codex skips them. Managed definitions are trusted by policy. [Hooks][H]

Example configuration with a placeholder executable. Omit the regex matcher, use an empty
string or use `*` for all occurrences. Keep decisions synchronous. Handler `timeout` counts
seconds and defaults to 600 for the events below except SessionEnd (default 1, maximum 3,
always synchronous). [Hooks][H]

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
  `agent_id`. Keep a local child-to-parent map anchored at a registered root. Prompt,
  permission and pre/post inputs optionally include strings `agent_id` and `agent_type`.
  A guaranteed nested join from parent session to parent agent is **Unknown**. Never
  parse IDs or derive parentage from paths, type or timing. [Hooks][H] [Schemas][S]
- Under [v1 headers](../api-v1.md#headers), send `Koala-Client: codex`, version 1.0,
  root `Koala-Session`, registered child `Koala-Subagent` when acting as that child and
  one `Koala-Correlation` per prompt. Fail unresolved attribution with `principalUnresolved`.
  Never fall back to a human. Validate strictly without coercion. Keep raw prompts, messages,
  tool arguments, outputs and machine paths out of storage, logs and requests.
- [OpenAI authentication](https://developers.openai.com/codex/auth/) documents
  `$CODEX_HOME/auth.json` and OS credential storage. Under [repository rules](../../AGENTS.md),
  never inspect, copy, modify, persist, log or transmit those files, keychain entries,
  ChatGPT or Claude credentials, tokens, keys or cookies. Keep room authentication separate.
  Never call a model or auth host, proxy requests or trigger unattended turns.

## Command hooks and v1 calls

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

Matcher — source. For startup, resume, clear, compact or fork, use `POST /v1/sessions` with the supplied sessionId, client and model. Reusing an ID resumes it. Fetch `GET /v1/brief` and retain its cursor. Compact can occur mid-turn.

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

Matcher — tool_name and aliases. Call `POST /v1/decide` with tool_use_id as callId, salted callHash, toolName, locally classified action, repo-relative paths, outsideRepo, destructive and lease fences. Check decision even on HTTP 200. On deny combine error.message and error.next as below. On allow return no output.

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

Matcher — tool_name and aliases. Only fires for approval requests. Recheck `POST /v1/decide` with the same callId only if reliably correlated (counted once). No tool_use_id is specified, so pairing is **Unknown**. Deny unresolved requests. Otherwise abstain on room allow to preserve native review. Any deny wins. A nested decision of `{"behavior":"allow"}` skips the prompt. Optional tool_input.description is a string or null.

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

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PermissionRequest",
    "decision": {
      "behavior": "deny",
      "message": "Cannot identify the call. Check session registration."
    }
  }
}
```

### PostToolUse

[Behavior][H] ·
[input](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/post-tool-use.command.input.schema.json)
[output](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/post-tool-use.command.output.schema.json)

Matcher — tool_name and aliases. Use `POST /v1/events` for tool.completed or tool.failed with the original callId when established. Bash nonzero exits also fire. A universal success discriminator is **Unknown**. Both tool_input and tool_response are arbitrary JSON. Bash and patch inputs use command, MCP inputs carry arguments.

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

Matcher — agent_type. Use `POST /v1/sessions/{id}/subagents` under the resolved root with subagentId from agent_id and parentSubagentId set to null for a direct child or the verified parent agent ID for a nested child.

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

Matcher — agent_type. Record `subagent.ended` via `POST /v1/events` for a confirmed end. Do not end the root.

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

Matcher — ignored. Record `turn.ended` via `POST /v1/events` for a confirmed turn end. Keep the session and leases open.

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
  permissionDecision ask can fail open. Never rewrite calls or approve on the user's behalf.
  [Hooks][H]
- On pre/post, optional string parent_tool_use_id identifies an outer shell call for
  intercepted patches. Optional workspace_cwd is a string, workspace_roots a string array
  (also optional on both stop events). Skip local target reads unless tool_target_is_remote
  is explicitly false. Pre review_only true means no execution or post event.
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

[OpenAI MCP](https://developers.openai.com/codex/mcp/) documents user config.toml and
trusted project `.codex/config.toml`. Use one `[mcp_servers.<name>]` table per server.
These are alternative stdio registration templates. Substitute the installed executable.

```toml
[mcp_servers.koalacode]
command = "<stdio-executable>"
args = []
```

```sh
codex mcp add koalacode -- <stdio-executable>
```

[CLI slash commands](https://developers.openai.com/codex/cli/slash-commands/) include
`/hooks`, `/mcp`, `/status` and `/statusline model project-name`.
[Configuration](https://developers.openai.com/codex/config-reference/) defines
`tui.status_line` as ordered footer item IDs. Custom `/koala` registration and a live
room footer provider are **Unknown**. Use `koala status` for room state (brief §7).

[H]: https://developers.openai.com/codex/hooks/
[S]: https://github.com/openai/codex/tree/main/codex-rs/hooks/schema/generated

## Questions for the owner

The owner resolved all five questions for v1 on 2026-12-26. These decisions guide
the adapter. Platform details marked **Unknown** above remain unverified.

1. [Session identity (D-204)](../decisions/D-204-codex-session-identity.md) — Use `session_id` for the session and `turn_id` for turn tracking. Never depend on environment variables or transcript files for identity.
2. [Sub-agent attribution (D-205)](../decisions/D-205-codex-subagent-attribution.md) — Keep a local child-to-parent map. Require a verified chain to the registered root. Apply the root member’s role and session leases. Deny gated actions with `principalUnresolved` if the chain breaks.
3. [Permission requests (D-206)](../decisions/D-206-codex-permission-requests.md) — Gate at `PreToolUse`. At `PermissionRequest`, deny ambiguous matches. For a verified match, recheck `/v1/decide` with the original `callId`. Deny room refusals and leave native Codex approval intact on room allow.
4. [Tool outcomes (D-207)](../decisions/D-207-codex-tool-outcomes.md) — Use documented, individually tested parsers per tool. Emit `tool.completed` or `tool.failed` only for a confirmed result. Treat ambiguity as Unknown locally and emit neither event. Propose unknown outcome reporting separately through the contract process.
5. [Room interface (D-208)](../decisions/D-208-codex-room-interface.md) — Use the Koala CLI and MCP tools for v1. Show room state with `koala status`. Defer custom `/koala` commands and a live room footer until Codex documents those interfaces.
