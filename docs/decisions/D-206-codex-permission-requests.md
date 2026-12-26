# D-206 — Codex permission requests

**Status** Decided for v1

**Decided by** Project owner, 2026-12-26 (KC-204)

## Context

`PermissionRequest` lacks a documented tool call ID. Concurrent requests can look identical.

See [Codex platform notes](../platform/codex.md) for sources and [API v1](../api-v1.md) for the room contract.

## Options

Require reliable pairing or guess by arrival order.

## Decision

Gate at `PreToolUse`. At `PermissionRequest`, deny ambiguous matches. For a verified match, recheck `/v1/decide` with the original `callId`. Deny room refusals and leave native Codex approval intact on room allow.
