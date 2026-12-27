# D-206 — Codex permission requests

**Status** Proposed

**Proposed by** Clients lane (KC-204). The owner has not approved it.

## Context

`PermissionRequest` has no tool call id, so no request can be paired with its `PreToolUse` call by any documented means.

See [Codex platform notes](../platform/codex.md) for sources and [API v1](../api-v1.md) for the room contract.

## Options

Deny every unpaired request (which denies them all), guess the pairing by arrival order, or let the native prompt run.

## Proposed decision

Gate at `PreToolUse`. At `PermissionRequest`, abstain so the native Codex prompt runs. Deny only when the room explicitly refuses, or when it is unreachable and `failMode` requires denial. Never deny just because the request cannot be paired, and never return `allow`.
