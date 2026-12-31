# Privacy

What a koalacode room stores, where, for how long and who can see it. "Test" names the files that
check a claim. `not_run` means that no test checks it.

## Where it is stored

**The room server's database.** It is a file on the computer of the member who runs the server:
`room.sqlite` in a `koalacode` folder under `$XDG_DATA_HOME` or `~/.local/share`, unless they chose
another one with `--file`. Up to two more files stand beside it, with `-wal` and `-shm` added to its
name. Whoever controls that computer can read all of it, private items included. Only that person's
account can open the files.

- **Test:** `packages/server/test/store-open.test.ts`, `packages/server/test/store-edges.test.ts`

**Each member's computer.** `koala` keeps the room's address, its name, the member's name, where the
repository is, and the member's room token. The token is in the system's keychain or in a file that
only they can read. The hooks keep a little state: the member's key for fingerprints, session ids
and events that couldn't be sent yet. It holds a hash of the token, but no token, prompt or tool
text.

- **Test:** `packages/cli/test/config.test.ts`, `packages/adapter-claude-code/test/hooks.test.ts`

## Events

The event log records what happened. The server never changes an event after writing it, and each
one holds the hash of the one before.

| Stored               | Examples                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| Who and when         | member id, session id, agent, model name, time                                                 |
| What a tool call was | tool name, whether it reads, writes or runs something, file paths, the decision and its reason |
| Coordination         | claimed paths, approvals, ids of tasks, decisions, handoffs and nudges                         |
| Counts               | the number of characters in a prompt or goal                                                   |
| Fingerprints         | a hash of each prompt and of each tool call                                                    |

**Never stored:** the text of a prompt, tool input or output, and file contents. The hooks don't
send them.

- **Test:** `packages/adapter-claude-code/test/hooks.test.ts` for all of it. For Codex,
  `packages/adapter-codex/test/hooks.test.ts` checks only the prompt.

**What the fingerprints reveal.** A fingerprint doesn't show the text, but someone who has the key
can check a guess at it. The fingerprint of a tool call covers everything the tool was given, such
as the new contents of a file. The length of a prompt is stored too, which makes guessing easier.

- Each member has their own key, so members can't check guesses about each other
  ([D-126](decisions/D-126-member-keys.md)).
- Whoever has the server's database has every key. They can check guesses at anyone's prompts and
  tool calls, private sessions included.
- **Test for the keys:** `packages/server/test/http-sessions.test.ts`. For the rest: not_run

**File paths and names can say a lot.** Keep sensitive information out of the names of files,
branches, worktrees and tools.

## What members write

The room stores the goal, decisions, tasks, handoffs and nudges as they were written. A handoff can
also name a branch, a commit and a worktree. The room also stores its name, the members' names and
its settings.

**Common secrets are removed first.** Text is searched for known kinds of tokens, private keys,
passwords in addresses and values next to words such as `password`. This can't recognise every
secret: a password in an ordinary sentence stays.

- **Test:** `packages/core/test/redact.test.ts`, `packages/server/test/http-memory.test.ts`,
  `packages/server/test/store-events.test.ts`

## Who can see it

- **Shared handoffs, and the goal, decisions and tasks,** are for every member of the room.
- **A private handoff** is for the two people it is between, and for owners and operators. When it
  passes on claims, every member still sees those claims: their paths, who they are kept for, and
  until when.
- **The text of a nudge** is only for its sender and the person it is for, also when the nudge is
  shared. A shared one shows every member in the log that it was sent. A private one shows that only
  to those two, owners and operators.
- **An owner's export holds everything**, the text of all nudges and all private items included. No
  other page or command shows an owner the text of nudges between others.
- **What happens in a private session** is for its member, owners and operators, with these
  exceptions.
- **Everyone still sees some things from a private session:** its claims and approvals, with their
  paths, who acted, with which agent and model, and when. The goal, decisions and tasks written in
  it are shared too.
- A visible event can point at a hidden one. That tells members that something private happened, and
  nothing else about it.

- **Test:** `packages/server/test/http-private.test.ts`, `packages/server/test/http-log.test.ts`,
  `packages/core/test/visible.test.ts`

## What leaves the room

- **What an agent reads from the room reaches its model provider.** The hooks and the MCP server
  give a member's own Claude Code or Codex the goal, decisions, tasks, handoffs and nudges. They
  also give it names of members, claims, approvals, file paths and, when the agent asks for them,
  events with their fingerprints and counts. The agent sees only what its member may see.
- **koalacode sends nothing else out.** There is no telemetry, and the server contacts nobody. The
  programs of members contact only the room's server.
- **Test:** `packages/server/test/http-source.test.ts` for the server, and `scripts/kc verify --only
  no-model-calls` for model providers. That members' programs contact nothing else: not_run

With `--log`, the server prints a line for each request: the method, the endpoint, the status and
the time taken. It doesn't say who sent it.

- **Test:** `packages/server/test/http-secrets.test.ts`

## How long it is kept

Whoever creates the room must choose how long events are kept, and separately how long content is
kept. Nothing is chosen for them.

- **Test:** `packages/cli/test/init.test.ts`

**What is older gets deleted**, when the server starts and once a day while it runs
([D-121](decisions/D-121-retention.md)). The owner can choose "until I delete it" instead.

- **Events** count from when they happened. Finished approvals and the daily counts go with them.
- **Content** goes by its own setting, open tasks and open handoffs included. A task counts from its
  last change, a handoff from when it was accepted or else sent, and a decision or nudge from when
  it was written. Only the current goal always stays.
- **Some things go earlier, whatever was chosen.** A claim is deleted about 7 days after it ended,
  and a new goal, or a change to a task or a name, replaces the old text.
- **Some things stay:** members with their names and roles, sessions and sub-agents without what
  they did, tokens and invites as hashes, and a signed checkpoint for the events that went. They
  hold no text that a member wrote to share.
- **How much content went** is noted only in an event, which is deleted later with the other events.
- **Copies stay too.** The server overwrites what it deletes in its own file. It can't reach a
  backup, or what the drive itself keeps.
- **A computer clock that jumps far ahead deletes too much**, and nothing can undo that.
- **Test:** `packages/server/test/prune.test.ts` and `packages/server/test/prune-job.test.ts`

## How to delete it

| What                                          | How                                                                                                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Everything in the room                        | stop the server and delete `room.sqlite`, the `-wal` and `-shm` files beside it, and any copies                                                                                       |
| The room's token and address on your computer | run `koala uninstall` in the repository                                                                                                                                               |
| The hooks' state on your computer             | `koala uninstall` deletes this repository's. For all rooms at once, close every session and delete `~/.koalacode/hooks/codex` for Codex, and the plugin's data folder for Claude Code |
| One member's content                          | the owner runs `koala forget <member>`                                                                                                                                                |

- **Test for `koala uninstall`:** `packages/cli/test/join.test.ts`,
  `packages/cli/test/config.test.ts`

`koala uninstall` doesn't remove the hooks, the plugin or the MCP setup, and you stay a member of
the room.

It deletes the hooks' state for the repository's current worktrees only. What the hooks kept for a
worktree that you removed earlier stays, and so does the hooks' state when `koala uninstall` says
that it couldn't clear it. Your token is gone by then. Delete the two folders in the table for that.

`koala revoke <member>` cancels a member's tokens. It deletes nothing that they wrote.

**Forgetting a member** ([D-130](decisions/D-130-export-and-forget.md)) deletes their decisions, the
tasks they made, the handoffs and nudges they sent, and the current goal if they set it. It ends
their access and replaces their name with one such as `forgotten-1`.

- **What stays:** what others wrote, also to them or about them, and changes they made to someone
  else's task. If they replaced someone else's decision, a note without their text stays in its
  place. Events, claims and approvals stay for as long as events are kept, with the member's
  id, file paths and times.
- **If another program is reading the room's file at that moment**, the text can stay in the file
  beside it until the next daily deletion.
- **Copies stay too:** backups, exports, and what other members' agents have read already.
- **Test:** `packages/server/test/http-forget.test.ts`

**The owner can export everything as JSON** with `koala export`, which saves it to a new file outside
the repository. The file holds private handoffs and nudges too, so keep it as safe as the room
itself. It holds no tokens, invites or keys that anyone could sign in or sign with.

- **Test:** `packages/server/test/http-export.test.ts`
