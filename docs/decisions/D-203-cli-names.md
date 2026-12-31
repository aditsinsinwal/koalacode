# D-203: Command names of the `koala` CLI

- **Status:** Decided, by the Clients lead, 2026-12-26 (KC-211).

## Context

The brief and the Clients plan name the commands in several places. One list keeps error messages,
slash commands and docs from drifting. The error catalogue in `packages/core` already tells people to
run `koala claim`, `koala nudge`, `koala status`, `koala doctor`, `koala join` and `koala tasks`.

## Decision

The command is `koala`, with `koalacode` as an alias.

| Command                         | What it does                                        | Task   |
| ------------------------------- | --------------------------------------------------- | ------ |
| `koala help`, `koala --version` | Show the commands, or the version                   | KC-211 |
| `koala init`                    | Set up a room                                       | KC-230 |
| `koala join <invite-link>`      | Join a room                                         | KC-231 |
| `koala uninstall`               | Remove what `join` added                            | KC-231 |
| `koala doctor [--fix]`          | Find and fix problems                               | KC-232 |
| `koala status`                  | Who holds what, approvals, nudges                   | KC-233 |
| `koala settings`                | Room settings, including `koala settings retention` | KC-233 |
| `koala members`                 | Members and roles                                   | KC-233 |
| `koala claim`, `koala release`  | Take or give up a lease                             | KC-233 |
| `koala approve`, `koala deny`   | Decide an approval request                          | KC-233 |
| `koala nudge`                   | Send a note to another member                       | KC-233 |
| `koala handoff`                 | Hand work over                                      | KC-233 |
| `koala tasks`                   | List tasks                                          | KC-233 |
| `koala dashboard`               | Print a one-time sign-in link                       | KC-265 |
| `koala export`                  | Export everything as JSON                           | KC-233 |
| `koala forget <member>`         | Delete a member's content                           | KC-233 |
| `koala revoke <member>`         | Cancel a member's token and print a new invite link | KC-264 |
| `koala audit`                   | Flag changes made without attribution               | KC-233 |
| `koala task start <task>`       | Create the task's branch and worktree               | KC-240 |
| `koala task finish`             | Hand off and release the claims                     | KC-240 |
| `koala watch`                   | Desktop notifications                               | KC-243 |
| `koala connect claude-code`     | Install the koalacode plugin in Claude Code         | KC-291 |
| `koala connect codex`           | Set Codex up for this project                       | KC-292 |

`koala tasks` lists. `koala task` acts on one task.

`koala dashboard` was first listed under KC-233. KC-265 built it, after the dashboard (D-124).

`koala connect claude-code` was added by KC-291 (D-210), and `koala connect codex` by KC-292
(D-211).

## Considered

- `koala task list` in place of `koala tasks`: one command fewer, but the core error message and the
  plan already say `koala tasks`.
