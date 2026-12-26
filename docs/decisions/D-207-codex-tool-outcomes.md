# D-207 — Codex tool outcomes

**Status** Proposed

**Proposed by** Clients lane (KC-204). The owner has not approved it.

## Context

A post hook can follow a failed command. API v1 has no unknown tool outcome.

See [Codex platform notes](../platform/codex.md) for sources and [API v1](../api-v1.md) for the room contract.

## Options

Assume success or require evidence for each outcome.

## Proposed decision

Use documented, individually tested parsers per tool. Emit `tool.completed` or `tool.failed` only for a confirmed result. Treat ambiguity as Unknown locally and emit neither event. Propose unknown outcome reporting separately through the contract process.
