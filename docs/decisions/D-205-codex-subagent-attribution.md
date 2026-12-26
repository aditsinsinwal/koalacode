# D-205 — Codex sub-agent attribution

**Status** Proposed

**Proposed by** Clients lane (KC-204). The owner has not approved it.

## Context

Sub-agent hooks carry the parent session id and an `agent_id`. No SubagentStart field says whether a child is nested. `agent_id` is optional on PreToolUse.

See [Codex platform notes](../platform/codex.md) for sources and [API v1](../api-v1.md) for the room contract.

## Options

Register every sub-agent under the hook's session with a null parent, or infer nesting from timing.

## Proposed decision

Register each sub-agent with `parentSubagentId: null`, which the contract defines as started by the session or unknown, and never infer nesting. The session's role and leases apply. If a call names an `agent_id` that cannot be registered, deny gated actions with `principalUnresolved`.
