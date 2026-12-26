# D-208 — Codex room interface

**Status** Proposed

**Proposed by** Clients lane (KC-204). The owner has not approved it.

## Context

Custom slash registration and dynamic footer support remain Unknown.

See [Codex platform notes](../platform/codex.md) for sources and [API v1](../api-v1.md) for the room contract.

## Options

Ship CLI and MCP access now or wait for native extensions.

## Proposed decision

Use the Koala CLI and MCP tools for v1. The member shows room state with `koala status` in their own terminal. The agent uses the MCP tools, and an agent-run `koala` command refuses. The MCP server refuses `post_handoff` under Codex, so an agent-drafted handoff has no path in v1. Defer custom `/koala` commands and a live room footer until Codex documents those interfaces.
