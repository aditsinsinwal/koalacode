# D-213: `/koala` commands and the status line

- **Status:** Open, 2026-12-30 (KC-242). Proposed by the Clients lead, for the Room lead to check
  when the pull request is verified.

## Context

Brief §7 asks for `/koala status`, `claim`, `handoff`, `nudge`, `approve` and `task` in both
clients where they are supported, and a Claude Code status line installed only with consent.
Brief §2.2 and D-210 let koalacode change Claude Code only through its own `claude plugin`
commands, never by editing its settings. The platform notes say that a plugin cannot set a status
line (claude-code §8), that a plugin skill named `koala` gives `/koala` with the rest in
`$ARGUMENTS` (§6, §9), and that Codex documents neither a way to register `/koala` nor a
command-backed status line item (codex, "Commands and status").

## Decision

- **Claude Code: one plugin skill.** `plugin/skills/koala/SKILL.md`, `name: koala`,
  `disable-model-invocation: true`, so only the member starts it. It maps each word to koalacode's
  MCP tools: `room_status`, `claim_paths`, `post_handoff`, `send_nudge`, `approval_status`,
  `list_tasks` and `create_task`. The calls go through the hooks like any other, and are attributed
  to the session.
  - It never runs the `koala` command, and it uses no `` !`command` `` injection, which would run a
    shell line built from what was typed without `PreToolUse`.
  - `/koala handoff` drafts the handoff from the conversation and calls `post_handoff`, whose exact
    text the member approves. Sent to themselves for the other client, KC-241 takes it over there.
  - `/koala approve` only lists the pending approvals and names `koala approve <id>` and
    `koala deny <id>`: a person decides in their own terminal, and an agent never does.
  - A test fails if the skill names a tool the MCP server does not have.
- **Claude Code: the status line is added by the member.** `koala statusline` prints one line: the
  room, the role, the member's live and reserved leases, pending approvals, unread nudges, and open
  handoffs when there are any. `koala statusline --setup` prints the `statusLine` block and the two
  files it can go in. koalacode never writes it. Adding it is the consent.
  - It reads Claude Code's input only for `workspace.current_dir` or `cwd`, and asks the room as the
    person, read only, within 3 seconds.
  - It always exits with 0, because Claude Code blanks the line otherwise. A repository with no room
    shows nothing. A room that does not answer shows one short line.
  - A missing or malformed value shows as `?`, never as 0.
- **Codex: none in v1.** Without a documented way, koalacode adds no Codex skill or custom prompt.
  The member runs `koala status` in a terminal, and the agent uses the `room_status` tool.

## Why

The skill gives every command with no new code path: the MCP tools already validate input, show
refusals as sentences and are gated by the hooks. Printing the status line block keeps the rule that
koalacode does not edit Claude Code's files, and makes consent explicit.

## Considered

- **Writing `statusLine` into Claude Code's settings after asking.** It would break brief §2.2 and
  D-210, and could replace a status line the member already has.
- **A skill that runs `koala <words>` through `` !`…` ``.** The typed words would reach a shell,
  and people-only commands would run in an agent's context.
- **A Codex skill.** Codex documents skills, but not how one is named `/koala` or how arguments
  arrive. Left until the platform notes can say.
