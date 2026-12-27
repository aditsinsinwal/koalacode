# D-204 — Codex session identity

**Status** Proposed

**Proposed by** Clients lane (KC-204). The owner has not approved it.

## Context

Hook inputs supply opaque ids. The merged MCP server takes a Codex session id only from the `koala_session_id` argument and needs `KOALA_CLIENT=codex`. No documented variable gives a shell command or MCP server the session id (Unknown).

See [Codex platform notes](../platform/codex.md) for sources and [API v1](../api-v1.md) for the room contract.

## Options

Rewrite koalacode's own MCP arguments from the hook, rely on an undocumented environment variable, or leave the MCP tools unusable under Codex.

## Proposed decision

Use `session_id` for the session and `turn_id` for turn tracking, never transcript files. Set `KOALA_CLIENT=codex` in the MCP config. A PreToolUse hook overwrites `koala_session_id`, and `koala_subagent_id` for sub-agents only, in koalacode's own MCP arguments with `updatedInput`, keeping the other arguments. This is the only rewrite. An agent-run `koala` command refuses.

Before this is relied on, check by hand that the required `permissionDecision: "allow"` does not skip MCP tool approval.
