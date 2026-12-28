# Privacy

What a koalacode room stores, where, for how long and who can see it. "Test" names the files that check
a claim. `not_run` means that no test checks it.

## Where it is stored

**The room server's database.** It is one file on the computer of the member who runs the server. Whoever
controls that computer can read all of it, private items included. Only that person's account can open the
file.

- **Test:** `packages/server/test/store-open.test.ts`, `packages/server/test/store-edges.test.ts`

**Each member's computer.** `koala` keeps the room's address and the member's room token, in the system's
keychain or in a file that only they can read. The hooks keep a little state, such as the room's salt,
session ids and events that couldn't be sent yet. It holds no token, prompt or tool text.

- **Test:** `packages/cli/test/config.test.ts`, `packages/adapter-claude-code/test/hooks.test.ts`

## Events

The event log records what happened. The server never changes an event after writing it, and each one
holds the hash of the one before.

| Stored               | Examples                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| Who and when         | member id, session id, agent, model name, time                                                 |
| What a tool call was | tool name, whether it reads, writes or runs something, file paths, the decision and its reason |
| Coordination         | claimed paths, approvals, ids of tasks, decisions, handoffs and nudges                         |
| Counts               | the number of characters in a prompt or goal                                                   |
| Fingerprints         | a hash of each prompt and of each tool call                                                    |

**Never stored:** the text of a prompt, tool input or output, and file contents. The hooks don't send them.

- **Test:** `packages/adapter-claude-code/test/hooks.test.ts`, `packages/adapter-codex/test/hooks.test.ts`

**What the fingerprints reveal.** They are made with a secret value of the room, so they can't be looked up
in a list made for another room. Each member's hooks get that value. A member who can see a fingerprint
could therefore check a guess at a short prompt or command.

- **Test for the value:** `packages/server/test/http-secrets.test.ts`. For the rest: not_run

**File paths and names can say a lot.** Keep sensitive information out of the names of files, branches,
worktrees and tools.

## What members write

The room stores the goal, decisions, tasks, handoffs and nudges as they were written. A handoff can also name a branch,
a commit and a worktree. The room also stores its name, the members' names and its settings.

**Common secrets are removed first.** Text is searched for known kinds of tokens, private keys, passwords in
addresses and values next to words such as `password`. This can't recognise every secret: a password in an
ordinary sentence stays.

- **Test:** `packages/core/test/redact.test.ts`, `packages/server/test/http-memory.test.ts`,
  `packages/server/test/store-events.test.ts`

## Who can see it

- **Shared items** are for every member of the room.
- **A private handoff** is for the two people it is between, and for owners and operators.
- **A private nudge** is for its sender and the person it is for. Owners and operators can see in the log that
  it was sent, but not its text.
- **What happens in a private session** is for its member, owners and operators, with these exceptions.
- **Everyone still sees some things from a private session:** its claims and approvals, with their paths, who acted,
  with which agent and model, and when. The goal, decisions and tasks written in it are shared too.
- A visible event can point at a hidden one. That tells members that something private happened, and
  nothing else about it.

- **Test:** `packages/server/test/http-private.test.ts`, `packages/server/test/http-log.test.ts`,
  `packages/core/test/visible.test.ts`

## What leaves the room

- **Room notes reach model providers.** The hooks and the MCP server give the goal, decisions, tasks, handoffs
  and nudges to a member's own Claude Code or Codex. From there they go to that member's model provider.
- **koalacode sends nothing else out.** There is no telemetry, and the server contacts nobody. The programs of
  members contact only the room's server.
- **Test:** `packages/server/test/http-source.test.ts`, `packages/cli/test/proxy.test.ts`, and
  `scripts/kc verify --only no-model-calls`

With `--log`, the server prints a line for each request: the method, the endpoint, the status and the time taken.
It doesn't say who sent it.

- **Test:** `packages/server/test/http-secrets.test.ts`

## How long it is kept

Whoever creates the room must choose how long events are kept, and separately how long content is kept. Nothing is
chosen for them.

- **Test:** `packages/cli/test/init.test.ts`

**The server doesn't delete old data yet**, whatever was chosen. Everything stays until someone deletes the
database.

## How to delete it

| What                            | How                                                          |
| ------------------------------- | ------------------------------------------------------------ |
| Everything in the room          | stop the server and delete its database file, and any copies |
| The connection on your computer | `koala uninstall`                                            |
| One member's content            | not possible yet                                             |
| A copy of everything, as JSON   | not possible yet                                             |

- **Test for `koala uninstall`:** `packages/cli/test/config.test.ts`, `packages/cli/test/init.test.ts`

`koala revoke <member>` cancels a member's tokens. It deletes nothing that they wrote.
