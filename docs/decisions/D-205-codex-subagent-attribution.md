# D-205 — Codex sub-agent attribution

**Status** Decided for v1

**Decided by** Project owner, 2026-12-26 (KC-204)

## Context

Nested parent sessions may be hard to link to registered agents.

See [Codex platform notes](../platform/codex.md) for sources and [API v1](../api-v1.md) for the room contract.

## Options

Require a verified chain or infer parentage from timing.

## Decision

Keep a local child-to-parent map. Require a verified chain to the registered root. Apply the root member’s role and session leases. Deny gated actions with `principalUnresolved` if the chain breaks.
