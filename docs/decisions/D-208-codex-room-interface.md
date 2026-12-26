# D-208 — Codex room interface

**Status** Decided for v1

**Decided by** Project owner, 2026-12-26 (KC-204)

## Context

Custom slash registration and dynamic footer support remain Unknown.

See [Codex platform notes](../platform/codex.md) for sources and [API v1](../api-v1.md) for the room contract.

## Options

Ship CLI and MCP access now or wait for native extensions.

## Decision

Use the Koala CLI and MCP tools for v1. Show room state with `koala status`. Defer custom `/koala` commands and a live room footer until Codex documents those interfaces.
