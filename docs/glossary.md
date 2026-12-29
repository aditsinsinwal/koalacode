# Glossary

These terms come from the [brief](brief.md) and the [server API](api-v1.md).

See also [how it works](how-it-works.md).

## The room and its people

- **Room:** one project's shared space on one server.
- **Room server:** the program one member runs to hold the room. It never calls a model.
- **Member:** a person in the room.
- **Setup code:** a one-time code the room server prints on its own terminal before the room
  exists. `koala init` uses it to create the room on that computer. It is never sent to members.
- **Invite:** a single-use link that lets a new member join. It lasts 72 hours.
- **Room token:** the secret your machine uses to prove to the server who you are. It is not your
  Claude or ChatGPT login.
- **Agent:** a Claude Code or Codex session working for a member.
- **Sub-agent:** a helper started by an agent. It has the same person's role and file claims.

## Roles

A member's agent is held to that member's role. Some actions, such as approving, are for people
only.

- **Owner:** manages members, roles, protected paths and settings.
- **Operator:** can do what a contributor can, and can also end other people's leases and approve
  requests.
- **Contributor:** edits files they have claimed, needs approval for protected paths, and can
  approve where the room's rules allow.
- **Viewer:** can only read.

## Working on files

- **Lease:** a temporary hold on some files, so that two agents don't edit them at once. You need one
  to edit. It lasts 60 minutes unless you ask otherwise, and at most 8 hours.
- **Claim:** to take a lease. Releasing gives it back.
- **Pending lease:** a lease kept for one member, while work changes hands or after they claim files
  with `koala claim` in their own terminal. The server refuses other members' edits to those files
  until one of that member's sessions takes it over or it expires, after 30 minutes unless asked
  otherwise.
- **Fence:** a number that goes up each time a lease is granted. When a hook asks about an
  edit that shows an old number, the server refuses it. Some shell commands, a switched-off hook or
  the `open` failMode can get past this: see [what it cannot do](how-it-works.md#what-it-cannot-do).
- **Path pattern (glob):** a way to name many files, such as `src/api/**` for everything under
  `src/api`.
- **Protected paths:** files the owner has marked as needing care, such as CI settings.
- **Task:** a piece of work in the room that a member can take.
- **Worktree:** a separate folder with its own git branch, so that tasks don't collide.

## Approvals and limits

- **Approval:** a yes from a person before a risky action, such as deleting files or force pushing.
  A request expires after 24 hours. You can't approve your own, unless you are the only person in
  the room with a role.
- **Approval policy:** the room's rules for which actions need approval and who may give it.
- **Usage cap:** an optional daily limit on a member's tool calls or approval requests. It has
  nothing to do with money.

## Sharing context

- **Project memory:** everything the team shares: the goal, decisions, tasks, handoffs, nudges and a
  summary of recent activity.
- **Goal:** one short statement of what the project is trying to do.
- **Decision:** a recorded choice. It is never edited, only replaced by a newer one.
- **Brief:** the summary of project memory your agent gets when it starts. It has a size limit, and
  says what it left out.
- **Handoff:** a note that passes work to another member, or to yourself in the other tool. It says
  what is done, what is left and what is still open.
- **Nudge:** a note to another member's agent. It arrives with their next prompt as information, and
  never starts their agent or tells it what to do.
- **Channel:** who can see something. **Shared** is for every member; **private** is for the author,
  the person it is addressed to, owners and operators. Leases and approvals are always visible to
  everyone.

## The record

- **Event:** one entry in the room's log, saying who did what and for whom.
- **Attribution:** the part of each event that names the person, the agent and, if known, the model.
- **Hash-chained log:** a log where each entry carries a fingerprint of the one before, so that
  changes to past entries can be noticed. It does not protect against the person who runs the
  server.
- **Audit:** looking for changes to the project that the log does not explain. No command does this
  yet. A `koala audit` is planned.
- **Retention:** how long things are kept. The owner must choose it, separately for the event log and
  for shared notes: a number of days, or until deleted.

## When the server can't be reached

The owner chooses one **failMode** for the room. A server that does not answer a hook in time counts
as unreachable.

- **`closed`:** everything is denied.
- **`open-reads`:** reading is allowed; edits and commands are denied. This is the suggested choice.
- **`open`:** everything is allowed, and recorded on your machine to send later.

## Parts you install

- **Hook:** a point where Claude Code or Codex runs another program, for example before using a tool.
- **Adapter:** the koalacode part for one client: its hooks and MCP server set up for Claude Code
  or Codex.
- **MCP server:** the add-on that gives your agent its room tools, such as claiming files.
- **`koala`:** the command you type. `koalacode` is another name for it.
- **Dashboard:** a small web page, served by the room server, showing activity, leases, tasks and
  approvals.
