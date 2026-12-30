# koalacode

A multiplayer layer for Claude Code and Codex. A small team works on one project with shared
memory, roles, file leases, approvals and handoffs, while each person stays on their own
subscription.

> **Status: early development.** You can try it from a clone. See [what is still missing](#still-missing).

koalacode works with Claude Code and Codex. It is not affiliated with or endorsed by Anthropic or
OpenAI.

## What it does

- **Shared project memory.** Every member's agent starts from the same goal, decisions, tasks and
  handoffs.
- **Claims on files.** An agent claims files before it edits them. While the claim lasts, the hooks
  refuse edits to those files by other members' agents.
- **Roles and approvals.** Each agent is held to its member's role, and risky actions wait for a
  person's approval.
- **Attribution.** The room's log records who asked and which agent acted.
- **Handoffs.** Pass work to another member, or from your Claude Code to your Codex and back, with
  what is done, what remains and the open questions.
- **A dashboard** in the browser, and the `koala` command for the terminal.

## How it works

One member runs a small room server on a private network. Each person runs their own `claude` or
`codex`, signed in with their own account. Hooks and an MCP server connect it to the room. The room
server coordinates. It never calls a model and never sees anyone's credentials.

See [How it works](docs/how-it-works.md) for a walkthrough and the [glossary](docs/glossary.md)
for room terms.

## Quick start

You need Node 22.18 or later, git, and your own Claude Code or Codex. koalacode is tested on macOS and
Ubuntu.

- [Quick start for Claude Code](docs/quickstart-claude-code.md)
- [Quick start for Codex](docs/quickstart-codex.md)

Both begin with creating a room, which one person does once. If a step prints an error, look it up in
[troubleshooting](docs/troubleshooting.md).

## Running a room

These commands are for owners, except the last two.

| Command                     | What it does                                                             |
| --------------------------- | ------------------------------------------------------------------------ |
| `koala revoke <member>`     | cancels a lost or exposed token and prints a new invite link             |
| `koala settings retention`  | shows or changes how long the room keeps data                            |
| `koala export --out <file>` | saves the whole room as JSON, private items and nudges included          |
| `koala forget <member>`     | removes a member's access and name, and deletes what they wrote for good |
| `koala dashboard`           | prints a link that signs your browser in to the dashboard                |
| `koala watch`               | notifies you about approvals and handoffs that wait for you              |

The server deletes data once it is older than the retention the owner chose, open tasks and handoffs
included. Only a backup of the server's data can bring it back. Run `koala help` for all
commands, or see the [command's own guide](packages/cli/README.md).

## Still missing

- **Packages.** Nothing is published on npm. You run koalacode from a clone.
- **Codex setup for all projects at once.** `koala join` offers to connect Claude Code and to set up
  Codex, and `koala connect claude-code` or `koala connect codex` does it later. Codex is set up one
  project at a time, and you still accept its hooks yourself in `/hooks`, as its
  [quick start](docs/quickstart-codex.md) shows.
- **A report of skipped hooks.** No command tells you yet when a member worked with their hooks off.
- **Proof on a real network.** Automatic tests run on one computer. The
  [check with two people on two computers](docs/manual-checks/kc-900.md) hasn't been done, and how long
  the hooks take on a network is unknown.

## What it doesn't do

- Run, proxy, schedule or pay for model requests.
- Drive another member's agent. A nudge is information, never a command.
- Replace git or code review.

## Not possible

- **One shared model context across people.** Personal subscriptions can't be shared or routed
  through third-party tools.
- **Using one person's subscription for another person's turn.**
- **Running agents unattended on subscriptions,** or having a nudge start a turn.
- **Preventing a member from disabling their own hooks.** At best, it can be detected afterwards.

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
