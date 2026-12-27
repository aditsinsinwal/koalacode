# Claude Code hook fixtures

Hook input payloads, one folder per event. They are **synthetic**: written from the Claude Code
platform notes (KC-201, `docs/platform/claude-code.md`), and **not yet checked against a real
client**. All paths, ids and text are made up.

- A field whose name or value the notes mark Unknown is left out. That includes the new source in
  `NotebookEdit`, `mcp_server`, and most `tool_response` objects. A `PostToolUse` fixture without
  `tool_response` does not mean the real payload lacks it.
- The sub-agent fixtures reuse the main `session_id`. Whether a real sub-agent does is Unknown, so
  no test may rely on it.
- The `mcp__plugin_...` tool name and its input are invented examples of the documented name format.

`scripts/capture-hooks` records the shapes a real client sends, to check these against.
