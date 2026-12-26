# D-202: The MCP server is written without an SDK

- **Status:** Decided, by the Clients lane (KC-210).

## Context

Brief §4 asks for one MCP server for Claude Code and Codex. Brief §12 asks for few dependencies,
each pinned exactly. We need only tools over stdio.

## Decision

- **No MCP SDK.** `packages/mcp` reads and writes newline-delimited JSON-RPC itself: `initialize`,
  `ping`, `tools/list`, `tools/call` and `notifications/tools/list_changed`. An SDK would bring
  transitive dependencies into a process that holds the member's room token, mostly for features
  we do not use.
- **Handshake revisions only** (`2025-11-25` and earlier). The current specification, `2026-07-28`,
  drops the handshake. It says a client that supports both asks with `server/discover` and falls back
  to `initialize` when it gets an error that is not one of the new ones. We answer `-32601`.
  Claude Code's documentation says it connects to servers without the new revision this way.
  A client that speaks only `2026-07-28` would not work.

Sources, read for KC-210: <https://modelcontextprotocol.io/specification/2025-11-25>,
<https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning>,
<https://code.claude.com/docs/en/mcp>.

## Choices the adapters rely on

- **Session.** A hook puts `koala_session_id` and, for a sub-agent only, `koala_subagent_id` in the
  arguments, and always overwrites what the model sent. It leaves `koala_subagent_id` out otherwise.
  Without the argument, the server uses `CLAUDE_CODE_SESSION_ID`, for Claude Code only.
- **Client.** The MCP configuration sets `KOALA_CLIENT`. It may be left out under Claude Code.
- **Role unknown.** When the role cannot be read, `tools/list` offers the read tools. The server
  sends `list_changed` once a call shows that the member may write.
- **Handoffs under Codex.** `post_handoff` sends `confirmedByMember: true`, so it works only where
  the member is known to approve each call. That is shown for Claude Code and not yet for Codex.
  The Codex adapter may lift the refusal once it can show the same.

## Considered

- The official TypeScript SDK: follows new revisions for us, at the cost above. Look again if we
  need more than tools, or if a client drops the handshake.
