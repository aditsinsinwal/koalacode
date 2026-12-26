# D-204 — Codex session identity

**Status** Decided for v1

**Decided by** Project owner, 2026-12-26 (KC-204)

## Context

Hook inputs supply opaque IDs. A stable transcript ID and standalone identity variables remain Unknown.

See [Codex platform notes](../platform/codex.md) for sources and [API v1](../api-v1.md) for the room contract.

## Options

Use hook IDs alone or require extra identity sources.

## Decision

Use `session_id` for the session and `turn_id` for turn tracking. Never depend on environment variables or transcript files for identity.
