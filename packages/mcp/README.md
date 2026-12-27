# @koalacode/mcp

The MCP server used by both Claude Code and Codex.

**Owned by the Clients lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:clients`.

`runServer({ connect, env, input, output })` serves the tools of brief §4 over stdio. `connect`
loads the connection settings. This package reads no files. See
[D-202](../../docs/decisions/D-202-mcp-without-sdk.md) for what the client adapters have to set.

`koalacode-mcp` (`src/main.ts`) starts the server with the room saved for the repository in
`CLAUDE_PROJECT_DIR`, or the current folder (KC-211).
