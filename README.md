# koalacode

A multiplayer layer for Claude Code and Codex. A small team works on one project with shared
memory, roles, file leases, approvals and handoffs, while each person stays on their own
subscription.

> **Status: early development.** You can try it from a clone. It isn't published as a package, and
> parts of the plan in [docs/brief.md](docs/brief.md) are still missing.

koalacode works with Claude Code and Codex. It is not affiliated with or endorsed by Anthropic or
OpenAI.

## What it will do

- **Shared project memory.** Every member's agent starts from the same goal, decisions, tasks and
  handoffs.
- **Leases.** Two agents never edit the same files at once.
- **Roles and approvals.** Each agent is held to its member's role, and risky actions wait for
  another member.
- **Attribution.** Every event records who asked and which agent acted.
- **Switching tools.** Move work from Claude Code to Codex, or back, with its context.

## How it works

One member runs a small room server on a private network. Each person runs their own `claude` or
`codex`, signed in with their own account. Hooks and an MCP server connect it to the room. The room
server coordinates. It never calls a model and never sees anyone's credentials.

See [How it works](docs/how-it-works.md) for a walkthrough and the [glossary](docs/glossary.md)
for room terms.

## Quick start

You need Node 22.18 or later, git, and your own Claude Code or Codex. Joining a room doesn't connect
your agent to it yet, so the quick starts show how to do that by hand.

- [Quick start for Claude Code](docs/quickstart-claude-code.md)
- [Quick start for Codex](docs/quickstart-codex.md)

Both begin with creating a room, which one person does once. If a step prints an error, look it up in
[troubleshooting](docs/troubleshooting.md).

If a member's token is lost or exposed, an owner can run `koala revoke <member>`. It cancels that
member's tokens and prints a new invite link for them.

The server deletes data once it is older than the retention the owner chose, open tasks and handoffs
included. Only a backup of the server's data can bring it back.

## What it doesn't do

- Run, proxy, schedule or pay for model requests.
- Drive another member's agent. A nudge is information, never a command.
- Replace git or code review.

## Not possible

- **One shared model context across people.** Personal subscriptions can't be shared or routed
  through third-party tools.
- **Using one person's subscription for another person's turn.**
- **Running agents unattended on subscriptions,** or having a nudge start a turn.
- **Preventing a member from disabling their own hooks.** koalacode can only detect it.

## Security

- Room members should be trusted collaborators. What they write reaches your agent.
- Room notes shown to a member's agent also reach that member's model provider.
- The room stores what members write to share, and facts about activity such as tool names, file
  paths, branch and worktree names, commit identifiers, model names and hashes. It doesn't store
  prompts, tool input or output, or file contents. Keep sensitive information out of names and
  paths.
- Hooks are guardrails, not a security boundary.
- Report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

More: [threat model](docs/threat-model.md), [privacy](docs/privacy.md),
[contributing](CONTRIBUTING.md).

## Licence

[MIT](LICENSE)
