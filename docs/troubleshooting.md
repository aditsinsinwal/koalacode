# Troubleshooting

Find the sentence koalacode printed, then read its cause and fix. Use your browser's or editor's
search on the first few words. See also the [glossary](glossary.md) and
[how it works](how-it-works.md).

Each quote is printed exactly as shown. A part in braces, such as `{name}`, changes from case to
case. The `koala` command prints the sentence on one line and the next step on the line after it.
Your agent sees both on one line. A test checks that every quote here is still in the code
(`packages/cli/test/troubleshooting.test.ts`).

## Contents

- [Exit codes](#exit-codes)
- [Setting up a room: `koala init`](#setting-up-a-room-koala-init)
- [Joining: `koala join`](#joining-koala-join)
- [Connecting Claude Code: `koala connect`](#connecting-claude-code-koala-connect)
- [Setting up Codex: `koala connect codex`](#setting-up-codex-koala-connect-codex)
- [This computer and this folder](#this-computer-and-this-folder)
  - [A lost or exposed token](#a-lost-or-exposed-token)
- [Typing a command](#typing-a-command)
- [Agent shells and people-only commands](#agent-shells-and-people-only-commands)
- [Reaching the room](#reaching-the-room)
- [Rooms reached only through a proxy](#rooms-reached-only-through-a-proxy)
- [Signing in to the dashboard: `koala dashboard`](#signing-in-to-the-dashboard-koala-dashboard)
- [How long data is kept: `koala settings retention`](#how-long-data-is-kept-koala-settings-retention)
- [What the room refuses](#what-the-room-refuses)
- [Starting and finishing a task: `koala task`](#starting-and-finishing-a-task-koala-task)
- [Deciding a request: `koala approve` and `koala deny`](#deciding-a-request-koala-approve-and-koala-deny)
- [What your agent sees from the hooks](#what-your-agent-sees-from-the-hooks)
- [`koala doctor` lines](#koala-doctor-lines)
- [Output that is not wrapped: `koala status 2>&1 | less`](#output-that-is-not-wrapped)

## Exit codes

`koala help` lists them. Scripts can rely on them.

| Code | Meaning                                                        |
| ---- | -------------------------------------------------------------- |
| 0    | It worked.                                                     |
| 1    | The room, or koalacode itself, refused.                        |
| 2    | The command was not typed correctly, or an answer was missing. |
| 3    | The room server cannot be reached.                             |
| 4    | This computer or folder is not set up for the room.            |
| 5    | koalacode failed. This is a bug.                               |

Add `--json` to any command to get the same error as `{"code", "params", "message", "next"}`.

## Setting up a room: `koala init`

Run `koala init` on the computer that runs the room server, in a git repository of your own, in
your own terminal.

> Use a loopback URL for --server.

> Run `koala help init` for the accepted values.

**Cause:** `koala init` creates the room through the server's local address only. **Fix:** pass the
address the server printed after "For koala init and other tools on this computer", such as
`http://127.0.0.1:5625`. Give the HTTPS address for other computers with `--network`.

> The setup code is wrong or was already used.

> Run `koala init` again on the machine that runs the server.

**Cause:** the setup code was mistyped, belongs to another server run, or already made a room.
**Fix:** copy the code the server printed on its own terminal, all of it. A server whose room already
exists prints no code. Never put the code in chat or in an agent's conversation.

> This server already has a room.

> Ask its owner for an invite link, then run `koala join <invite-link>`.

> If owner setup was interrupted and there is no sign-in, stop the server, preserve the old store, start with a fresh store, then run koala uninstall and koala init.

**Cause:** the room file the server uses already holds a room. **Fix:** if you are the owner and
`koala status` works in your admin repository, use `koala init --resume` (below). Otherwise follow
the next step. "Preserve the old store" means keep the old `--file` aside rather than delete it.

> This repository already has a room connection.

> Use a different repository or run `koala uninstall` first.

**Cause:** this repository (and its worktrees, which share it) already holds a sign-in.
**Fix:** use a separate disposable admin repository for the owner, or remove the old connection.

Stop active sessions first. `koala uninstall` also deletes this repository's hook state across its
worktrees, including the room salt, session IDs, the hash of the server URL and token, and queued
unsent events. Hook state remains for worktrees you already removed with `git worktree remove`.
Let the hooks send pending events first if you need them. Installed integrations
stay in place. Your server membership stays active until an owner runs `koala revoke`.

> Could not clear this repository’s hook state.

> Check your worktrees and hook folder permissions, then run `koala uninstall` again.

Check that Git can list your worktrees and that you can write to the Koala plugin data folder
and `~/.koalacode/hooks/codex`. Run the command with the same home and Claude config directory
you used for the hooks.

> Removed the token and connection details, but could not clear all hook state.

**Cause:** `koala uninstall` signed you out first, then could not clear this repository's hook
state, for example because `~/.claude/plugins` is a link, Git is older than 2.36, or `HOME` is
not set. **Fix:** the files left behind are named by hashes, so you can't pick out this
repository's. Close every Claude Code and Codex session, then delete both folders:
`~/.koalacode/hooks/codex` and `~/.claude/plugins/data/koala-koalacode` (under
`CLAUDE_CONFIG_DIR` instead of `~/.claude` if it is set). That clears the hook state of every room
on this computer, including events not sent yet. The hooks start afresh in the next session.

> Choose retention for both events and content.

> Pass `--retention EVENTS,CONTENT` using days or until-deleted for each.

**Cause:** log retention has no default. Only the owner can choose it. **Fix:** for example
`--retention 30,30`, or `--retention 90,until-deleted`. Days run from 1 to 3650.

> Each entry in --members needs a unique member name and a valid role.

> Members as name:role separated by commas. Roles: {roles}.

**Cause:** an entry is not `name:role`, a name is used twice or is your own, or the role is not one
of owner, operator, contributor, viewer. **Fix:** for example
`--members pilot-a:operator,pilot-b:contributor`. Names use lower-case letters, digits and `-`.

> Use local or the server’s HTTPS URL for --network.

**Cause:** the invite address was neither `local` nor an `https://` address. **Fix:** answer `local`
when everyone is on this computer, or give the member address the server printed.

> The room name, owner name or server address cannot be saved. Remove control and invisible characters.

> Use suggested or valid JSON for --approval-policy.

> Check the value for {field}.

**Cause:** the room setting named there is not in the format the room accepts. **Fix:** run
`koala help init`, or accept the suggested value by pressing Enter.

> Use --resume with only --members, --network and --json.

> Resume from the local owner connection.

**Cause:** `--resume` finishes invitations with the owner sign-in already saved in this repository,
which must point at the server's loopback address. **Fix:** run it in the owner's admin repository
with only the flags named.

> Setup was interrupted. The room may exist without a saved owner sign-in.

> The room exists without a usable owner sign-in on this computer.

> Check the server and your config folder. If the room was created, stop the server and keep its store aside. Start with a fresh store, run `koala uninstall` to clear any incomplete connection, then run `koala init` with the new setup code.

**Cause:** the room was created, but the owner's token could not be saved, or the server stopped
answering in the middle. Nobody can manage a room without an owner sign-in. **Fix:** as the next step
says. The old room file is kept, not deleted.

> The room exists. {reason} Still to invite: {names}.

> Check the server, then run `koala init --resume --members {list}`.

**Cause:** the room and your sign-in are saved, but some invitations failed. Links printed above the
error still work. The reason is one of these:

> The server returned the wrong member.

> Could not invite {name}.

> This server cannot renew a pending invite without a member list.

> Check the server version and restore member listing before renewing the invite.

> Check the role and membership of {name} before retrying.

> Could not renew the invite for {name}.

> The server returned an invalid invite.

**Fix:** run the suggested `koala init --resume` command, which renews the invites of members who
have not joined yet. A member already invited with another role must be checked by hand.

## Joining: `koala join`

> No invite link was given.

> That is not an invite link.

> Run `koala join` and paste the whole link, which starts with https:// and has `/join#` in it. `koala join <invite-link>` also works.

**Cause:** the link is missing, cut short, or was changed by a chat app. A link to another computer
must be `https://`. Only a link to this same computer may be `http://127.0.0.1`. **Fix:** run
`koala join` at a terminal and paste the whole link when it asks. It is not shown, and it stays out
of the shell history and the process list. `koala join '<invite-link>'`, in single quotes, also
works.

> No invite link was given, and there is no terminal to ask for it.

> Run `koala join` at a terminal, which asks for the link without showing it, or run `koala join <invite-link>`.

**Cause:** `koala join` ran without the link, from a script or with `--json`, so it could not ask.
**Fix:** run it at a terminal, or pass the link as an argument.

> This invite link has expired or was already used.

> Ask the room owner for a new invite link, then run `koala join <invite-link>`.

**Cause:** each link works once and lasts 72 hours. **Fix:** if it expired before anyone joined,
the owner runs `koala init --resume --members <name>:<role>` to renew it. If it was used, someone
joined with it: tell the owner at once, and read
[A lost or exposed token](#a-lost-or-exposed-token).

> The server's answer was not in the expected format.

> Check that the server is up to date. The invite is now used, so ask the room owner for a new one once this is fixed.

**Cause:** the server joined you but sent back something this koala cannot read, usually because one
of them is older. **Fix:** update both to the same release, then ask for a new link.

> The room details are not in the expected format.

> Check the invite link and try again.

**Cause:** a value from the server could not be saved safely. **Fix:** as above.

> You chose not to connect it. Run `koala connect claude-code` to connect it.

**Cause:** you answered no when `koala join` offered to connect Claude Code. **Fix:** none needed.
Run `koala connect claude-code` when you want it, or start Claude Code with `--plugin-dir` as the
quick start shows.

> You chose not to connect it. Run `koala connect codex` to set it up for this project.

**Cause:** you answered no when `koala join` offered to set up Codex for this project. **Fix:** none
needed. Run `koala connect codex` when you want it, or set Codex up by hand as its quick start
shows.

> It is not connected yet. Run `koala connect claude-code` to see why.

> It is not fully set up yet. Run `koala connect codex` to see what to add by hand.

**Cause:** you joined, but connecting Claude Code or setting up Codex failed. `koala join` still
exits with 0, because the join worked and its invite link is spent
([D-212](decisions/D-212-join-connect-exit-code.md)). **Fix:** run the command it names, which has
its own exit codes. A script reads the steps in `koala join --json` instead of the exit code.

## Connecting Claude Code: `koala connect`

`koala connect claude-code --dry-run` prints the commands it would run, and runs none. Every error
here, apart from a command that failed while changing something, leaves Claude Code as it was.

> Claude Code was not found on PATH.

> Install Claude Code {version} or later, check that `claude --version` works in this terminal, then try again.

**Cause:** there is no `claude` program on an absolute `PATH` entry in this terminal. **Fix:**
install Claude Code, or open a terminal where `claude --version` works.

> Claude Code {version} is too old for koalacode, which needs {version} or later.

> Update Claude Code, then try again. Nothing was changed.

**Cause:** older versions let a call through when a hook crashes or hangs. **Fix:** update Claude
Code.

> `{command}` did not print a version koalacode can read.

> Check that `claude --version` works in this terminal, then try again. Nothing was changed.

> Check that Claude Code is up to date and that this command works in your terminal, then try again. Nothing was changed.

**Cause:** `claude` failed, or printed something koala cannot read. The line before the step names
the command, and what Claude Code said when it failed. **Fix:** run that command yourself to see
why.

> Fix what Claude Code said, then run `koala connect claude-code` again.

**Cause:** `claude plugin marketplace add` or `claude plugin install` failed. The line before it
quotes Claude Code, and the step says which command ran first. **Fix:** fix what Claude Code said
and run it again: what is already done is skipped. To remove what was added, run the two commands
the step ends with.

> Claude Code already has a marketplace named {name} that is not this checkout: {folder}

> If it is an old checkout, run `{command}`, which also uninstalls its plugin, then try again. Nothing was changed.

**Cause:** a marketplace called `koalacode` was added from another clone, a moved one, or not from a
folder. koala never replaces it. **Fix:** if it is yours and old, run
`claude plugin marketplace remove koalacode`, then `koala connect claude-code` again.

> This koalacode checkout's Claude Code plugin is missing or incomplete.

> Run `git status` and `npm ci` in the koalacode checkout, then try again.

**Cause:** files under `packages/adapter-claude-code` are missing. **Fix:** restore them with git.

> Name the client to connect.

> `{client}` is not a client koala can connect.

> Run `koala connect claude-code` or `koala connect codex`. Add `--dry-run` to see what it would do first.

**Fix:** name `claude-code` or `codex`.

## Setting up Codex: `koala connect codex`

`koala connect codex --dry-run` prints what it would write, and writes nothing. Every error here
leaves the project's `.codex/` as it was, unless the next step says which file was written first.
It never starts Codex.

> Codex was not found on PATH.

> Install Codex, check that it starts in this terminal, then try again. Nothing was changed.

**Cause:** no `codex` in a folder on `PATH`. **Fix:** install Codex, or open a terminal where
`codex --version` works.

> Codex would not find {programs} on PATH, so the koalacode hooks and tools would not start.

> Put the koalacode checkout's node_modules/.bin on PATH, as docs/quickstart-codex.md shows, then try again. Nothing was changed.

**Cause:** the files koala writes start `koalacode-codex-hook` and `koalacode-mcp` by name, and
Codex would not find them. **Fix:** add the checkout's `node_modules/.bin` to `PATH` in your shell
profile, as the [quick start](quickstart-codex.md#before-you-start) shows.

> {path} is your home folder, so its .codex is Codex's own folder for every project.

> {path} is Codex's own folder, which holds its settings for every project.

> Run `koala connect codex` inside a project repository. Nothing was changed.

> Run `koala connect codex` inside a project repository, and check where CODEX_HOME and ~/.codex point. Nothing was changed.

**Cause:** the repository's top level is your home folder, as with dotfiles kept in git, or
`CODEX_HOME` or `~/.codex` names the project's `.codex`, through a link too. koala checks
`~/.codex` even when `CODEX_HOME` is set, because Codex uses it again once `CODEX_HOME` is unset.
Writing there would change Codex for every project, so koala stops before it reads anything in the
folder, in a dry run too. **Fix:** run it inside the project's own repository, and make sure neither
`CODEX_HOME` nor `~/.codex` points at the project's `.codex`.

> This koalacode checkout's Codex templates are missing or incomplete.

**Cause:** files under `packages/adapter-codex/templates` are missing or changed. **Fix:** restore
them with git.

> {path} is a link or not a folder, so koala does not write in it.

> Make .codex a plain folder in the project, or set Codex up by hand as docs/quickstart-codex.md shows. Nothing was changed.

> {path} is a link or not a file, so koala does not write it.

> Make it a plain file, or set Codex up by hand as docs/quickstart-codex.md shows. Nothing was changed.

**Cause:** writing through a link could change a file outside the project. **Fix:** replace the link
with a plain folder or file, or set Codex up by hand.

> koala could not read {path}.

> Check that you can read it, then run `koala connect codex` again. Nothing was changed.

**Cause:** the file's permissions do not let you read it. **Fix:** as the next step says.

> {path} changed while koala was asking, so koala did not write it.

> koala could not write {path}.

> Check that you can write in {folder}, then run `koala connect codex` again.

**Cause:** another program changed the file while koala waited for your answer, or the folder is
read-only. **Fix:** as the next step says. Running it again keeps what it already wrote.

> Codex is not fully set up for this project.

> {file} is left as it is, because {reason}. Add this by hand:

**Cause:** koala could not add to that file with certainty, so it left the file as it was, byte
for byte, and wrote only the other one. The reason is one of: the file is not UTF-8 text without a
byte order mark; it is not valid JSON, or would not come back the same when written again; it has a
`koalacode-codex-hook` hook that differs from koala's; the config already has `koalacode` settings
that differ from koala's, sets `mcp_servers` as a key, or has a multi-line string or a value over
several lines; or a block koala added was changed or moved. **Fix:** add the printed lines
yourself, then run `koala connect codex` again. It finds an exact copy of its lines, as a table of
its own, and changes nothing.

> Git does not ignore .codex/, so these files can be committed and shared. What koala adds holds no token and no path of this computer, only the names of commands on PATH.

> These files also hold your own settings, which may include a token or a path: check them before you commit them.

**Cause:** the project's `.gitignore` does not cover `.codex/`. The second line appears when a file
was already there before koala added to it. **Fix:** before you commit, read each file whole, and
keep tokens and paths of your computer out of it, for example in another server's `env`. Or add
`.codex/` to `.gitignore` to keep the setup yours.

> .codex/config.toml sets `approvals_reviewer` to something other than "user". koalacode expects you to answer its approval prompts yourself, so set it to "user" here.

**Cause:** with another reviewer, such as `auto_review`, an agent may answer the prompts that
koalacode's tools raise before stored text is posted. koala does not change this setting for you.
**Fix:** set `approvals_reviewer = "user"` at the top of the file, or remove the line to use the
default.

> This is a linked git worktree. Codex may read the hooks from the main checkout instead, so run `koala connect codex` there too.

**Cause:** Codex can read a worktree's project hooks from the main checkout
([platform notes](platform/codex.md#installation-and-coverage)). **Fix:** run it in the main
checkout too.

> .codex/config.toml turns hooks off, so Codex will not run the koalacode hooks.

**Cause:** the project's config sets `hooks = false`. **Fix:** remove that line if you want the
koalacode hooks.

> Nothing was changed. Run `koala connect codex` when you want to set up Codex here.

**Cause:** you answered no. **Fix:** none needed.

## This computer and this folder

koalacode keeps one sign-in per git repository, under `~/.config/koalacode` (or
`$XDG_CONFIG_HOME/koalacode`). Worktrees of a repository share it. Another clone, or the same clone
after it was moved, needs its own `koala join`.

> You are not signed in to this room.

> Run `koala join <invite-link>` with the link from the room owner.

**Cause:** this repository has no saved room. You may be in another clone, a moved clone, or a
different `XDG_CONFIG_HOME`. **Fix:** run the command in the repository you joined from, or join
with a new link. A link works once, so the owner runs `koala revoke <member>` for a new one (see
[A lost or exposed token](#a-lost-or-exposed-token)). This also ends the sign-in of your other clone.

> Your sign-in for this room is no longer stored on this computer.

> Ask the room owner for a new invite link, then run `koala join <invite-link>`.

**Cause:** the room's details are saved, but the token was removed from the keychain or the token
file. **Fix:** as the next step says.

> This folder is not in a git repository.

> Run `koala` inside your project's folder.

> koalacode cannot find git.

> Install git, then try again.

**Cause:** koalacode finds your room through the repository. Only absolute folders on `PATH` are
searched. **Fix:** `cd` into the project, or install git.

> koalacode cannot use its config folder.

> Check the permissions of ~/.config/koalacode, or of XDG_CONFIG_HOME if you set it.

**Cause:** the folder cannot be created or written, belongs to another user, or is a link that
leads nowhere. A link to a folder of yours works. **Fix:** make it a folder of yours, readable only
by you.

> The koalacode config folder is inside a git repository, where a token could be committed.

> Set XDG_CONFIG_HOME to a folder of yours that is not in a git repository.

**Cause:** often a home folder that is itself a git repository (dotfiles). While this lasts, the
Claude Code hooks cannot tell whether a folder has a room and refuse changes. **Fix:** as the next
step says, in the shell profile that starts your agent too.

> koalacode's saved room details for this folder are damaged or were changed.

> Ask the room owner for a new invite link, then run `koala join <invite-link>`.

**Cause:** the saved file was edited, or it belongs to another repository. **Fix:** run
`koala uninstall`, then join again.

> Other users of this computer could read your room token.

> Ask the room owner for a new invite link, then run `koala join <invite-link>`.

**Cause:** the token file is readable by other users or is a link. **Fix:** run
`koala doctor --fix` to make it private again. Someone may have read the token, so tell the owner,
and read [A lost or exposed token](#a-lost-or-exposed-token): the owner can cancel it with
`koala revoke`.

> Your keychain did not give koalacode its room token.

> Unlock your keychain, then try again.

> koalacode could not change what it has stored for this room.

> Unlock your keychain and check the config folder permissions, then try again.

**Cause:** the macOS keychain or Linux secret service is locked, or refused. **Fix:** unlock it. A
computer with no keychain tool uses a private file instead.

> koalacode hit an unexpected problem.

> Run the command again. If it keeps happening, report it.

**Cause:** a bug. The cause is not printed, because it could contain a token. **Fix:** open an issue
with the command (no links or tokens) and the exit code, which is 5.

### A lost or exposed token

Tell the room owner at once. The owner runs, in their own terminal:

```sh
koala revoke <member>
```

It names the member and asks first. `--yes` answers the question, and is needed with `--json` or
without a terminal. Then it cancels every token and unused invite link of that member, ends their
sessions and frees their leases. It prints a new invite link for the same member, and says what was
revoked:

> {name}'s old token no longer works: {n tokens were} revoked, and so was any unused invite link for {name}.

> {name} had no token to revoke, and any unused invite link for {name} no longer works.

Send the link privately. The member runs `koala uninstall`, then `koala join '<new-invite-link>'`.
Add `--network <https-url>` for a link that works on other computers, as with `koala init`. Each
"join again with a new link" on this page means this.

Only an owner may revoke, and only in a terminal that Claude Code or Codex did not start. An owner
cannot revoke their own token, because the command needs it to ask for the new link:

> You cannot revoke your own token with it.

> Ask another owner to run `koala revoke {name}` for you.

> You are the only owner. On the server's computer, add another with `koala init --resume --members <new-name>:owner`, then ask them to run `koala revoke {name}` for you.

> No member of the room is called {name} or has that id.

> Check the name. `koala status` shows each active member’s name and id.

**Cause:** the name or id matches no member, or the member was forgotten. A name must match
exactly. **Fix:** use the exact name or id.

> More than one member is called {name}.

> Run `koala revoke` with the member id instead: {ids}.

> The room sent a member name that koala cannot show safely. Nothing was changed.

> Check that the server is a koalacode room server and is up to date.

**Cause:** the server is faulty or not a koalacode server. **Fix:** as the next step says.

> The room server did not answer, so koala cannot tell whether {name}'s tokens were revoked. {message}

**Cause:** the connection failed or timed out during the revoke. The revoke may or may not have
happened.

> {revoked} The new invite link could not be issued. {message}

> {revoked} The room server did not answer the request for a new invite link, so koala cannot tell whether one was issued. {message}

**Cause:** the revoke worked, but the room gave no usable invite, or its answer was lost. The old
token is cancelled either way. **Fix:** for all three, the next step names the command to run
again, with the same `--network`. A rate-limited request first says how long to wait.

> Check the server, then run `{command}`. It is safe to run again: it issues a new invite link, and revokes anything {name} still has.

## Typing a command

> There is no `koala {name}` command.

> There is no {flag} flag here.

> {flag} does not take a value.

> {flag} needs a value.

> There are too many words after `koala {command}`.

> `{word}` was not expected there.

> Run `koala help` to see the commands.

**Fix:** run `koala help <command>` for the flags. A value that starts with `-` is written
`--name=-value`. Commands that can take a secret never repeat the extra words.

> This needs an answer, and none was given. Pass `--{flag}`.

> Add `--{flag}` to the command. `koala help` explains each flag.

**Cause:** the command would ask a question, but there is no terminal to ask at, or `--json` was
given. **Fix:** pass the flag. For `join` and `uninstall` that is `--yes`, after reading what they
will change.

> Check the arguments for koala {command}.

**Cause:** the words after the command did not fit. The next line repeats the command's summary.
For `nudge` and `handoff send` it also means the member name matched nobody, or more than one
member. For `handoff send` it means `--confirm` or one of `--done`, `--remaining` and `--questions`
is missing. **Fix:** use a unique name or id from `koala status`.

> Use --reinstall with --fix.

## Agent shells and people-only commands

`init`, `join`, `uninstall`, `revoke`, `dashboard`, `settings`, `approve`, `deny`, `task`, `watch`,
`export`, `forget` and `handoff send` are for people. `koala` treats a shell as an agent's when
Claude Code or Codex has set its variables, for example in a terminal opened from inside the agent.
The Claude Code and Codex hooks also stop all of them except `handoff send` before they run.
`handoff send` gets past the hooks and is refused by `koala` itself, with the message below.

> Only a person can do this, not an agent.

> Do it yourself with the `koala` command or in the dashboard.

**Cause:** the command ran in an agent's shell, or an agent's MCP tool tried something only a person
may do, such as a Codex agent posting a handoff. **Fix:** run it yourself in a terminal that was not
started by Claude Code or Codex.

> This looks like an agent session, but its session id cannot be used.

> Start a new session in this folder, then try again.

**Cause:** the shell has a Claude Code session id that the room cannot use. **Fix:** start a new
Claude Code session in this folder. In an agent, use the koalacode MCP tools such as `room_status`.
As a person, use your own terminal.

> This was run by Codex or by a plugin hook, and koala cannot tell which session it is.

> Run the command yourself, in a terminal that Claude Code or Codex did not start.

**Cause:** the shell has Codex's `CODEX_THREAD_ID` or `CODEX_SESSION_ID`, or only the variables a
plugin hook gets. koala never uses the Codex ones as a session id, so it refuses room commands
wherever they are set. That Codex sets them in its shells is read from its source, not its
documentation. Where they are missing, koala cannot tell a Codex shell from your own terminal.
**Fix:** in an agent, use the koalacode MCP tools such as `room_status`. As a person, use your own
terminal.

> The koala command cannot identify this agent. Use room_status or the corresponding koalacode MCP tool.

**Cause:** the Codex hook found `koala` or `koalacode` in a shell command the agent was about to run,
and denied it. Matching the command text is a guardrail, not a security boundary: an alias, a
script or a wrapper such as `time koala status` gets past it. **Fix:** the agent uses the MCP tools.
You run `koala` in your own terminal.

> {what}, so koalacode blocked it. A person must run it themselves, in their own terminal. An agent never runs it, also not through env, sh -c or another wrapper. Tell your person what you need instead.

**Cause:** the Claude Code or Codex hook found a people-only command, such as `koala approve` or
`koala deny`, in a shell command the agent was about to run. `{what}` names it, for example
"`koala approve` is for people only". It covers every people-only command listed above except
`handoff send`. The hook looks behind `env` (also `env -S`), `command`, `exec`, `sudo`, `npx`
(also `npx koalacode@latest`), `xargs` and the like, and inside `sh -c` and `bash -c`. It refuses before it asks the room, in any
repository. It reads command text, so it is a guardrail, not a security boundary. **Fix:** run the
command yourself in your own terminal. The agent can tell you the approval id it is waiting for.

## Deciding a request: `koala approve` and `koala deny`

Both show the request first: who asks, for whom, what kind of action, and the command or paths.
Characters that could hide text, such as a right-to-left mark or a zero-width space, are written out
as `\u{…}`, and a backslash as two. Then they ask `Approve {id}? [y/N]`. Anything but `y` or
`yes`, an empty answer included, decides nothing.

> `koala {command}` asks a person at a terminal, and this has none.

> Run `koala {command}` yourself, in your own terminal. No flag answers for you, so a script or an agent cannot decide.

**Cause:** the command ran without a terminal to ask at, for example in a script, a pipe or a job.
There is no `--yes` flag on purpose: an agent could pass it too. With `--json` it still asks at the
terminal, on stderr, and prints only the result on stdout; without a terminal `--json` prints this
error, code `terminalRequired`, and exits with 1. **Fix:** run it yourself in a terminal, or decide
in the dashboard.

## Reaching the room

> The room server cannot be reached.

> The room server took too long to answer.

> The room server ran into a problem.

> Run `koala doctor` to find the problem.

**Cause:** the server is stopped, the address or port is wrong, the network or certificate is wrong,
the server redirected the request, or the answer was not the room's. The `koala` command waits 10
seconds; a hook waits 800 ms in all. **Fix:** run `koala doctor` and read its `health` line. Ask the
person who runs the server whether it is up. On another computer, check that the HTTPS name matches
the certificate and that `NODE_EXTRA_CA_CERTS` names a private CA, if you use one.
`NODE_TLS_REJECT_UNAUTHORIZED=0` does not skip the check, so use `NODE_EXTRA_CA_CERTS` instead.

Inside an agent, the room's failMode adds one of these:

> Nothing can run until the room is back.

> You can still read files, but not change them.

> You can keep working, and your activity will sync later.

**Cause:** the owner chose `closed`, `open-reads` or `open` in `koala init`. **Fix:** bring the
server back. With `open`, nothing is refused and nothing is shown.

> {field} has a value that is not allowed here.

> Choose one of the allowed values and try again.

**Cause:** the field is `serverUrl`: the saved address is plain `http://` to another computer, or carries a user name. Tokens
are sent only over HTTPS, or plain HTTP to this same computer. **Fix:** use the server's HTTPS
address, then join again.

## Rooms reached only through a proxy

koalacode sends room requests straight to the room server, so a proxy never sees your room token.
The `koala` command, the MCP server and the hooks never use a proxy from the environment for room
requests. `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`, `NODE_USE_ENV_PROXY` and Node's
`--use-env-proxy` do not change where they go, in upper or lower case. A room that this computer
can reach only through such a proxy cannot be used. Before pull request #90, the `koala` command
and the MCP server followed the proxy when `NODE_USE_ENV_PROXY` was set; update an older checkout.

**Symptom:** `koala doctor` prints "The room server did not return a valid health response within
800 ms." and the agent sees "The room server cannot be reached.", while the server is up and other
people can reach it.

**Fix:** make the room reachable without the proxy: a private network that routes to the server, or
a server address on your own network. Adding the server to `NO_PROXY` does nothing, because no proxy
is used. Don't run a forwarding proxy on your own computer to reach it: it would see the token.

## Signing in to the dashboard: `koala dashboard`

`koala dashboard` prints a link that signs your browser in as you. It works once and ends after 5
minutes. Run it in your own terminal. In an agent's shell it prints "Only a person can do this, not
an agent." (above).

> The room server sent a dashboard link that koala will not print.

> Run `koala dashboard` again. If it keeps happening, run `koala doctor`.

**Cause:** the code in the server's answer was not a dashboard code (`dash_` followed by at least 32
letters, digits, `_` and `-`), held something that looks like a room token, or came without a valid end
time. koala prints nothing of it. **Fix:** run the command again. If it keeps happening, the server
or something between you and it is changing answers: run `koala doctor` and tell the person who
runs the server.

> The room server is too old for your koalacode.

> Ask the person who runs the server to update it.

**Cause:** the dashboard needs a room server with API version 1.3. A server on 1.1 or 1.2 doesn't know
the request at all, and `koala dashboard` reports that as this. `koala doctor` can still pass such a
server, because other commands still work with it. **Fix:** as the next step says.

A link that has been used or has ended still opens the sign-in page with its button. Only pressing
the button shows that it does not work. Run `koala dashboard` again for a new one. A server restart ends every link and dashboard session.

## How long data is kept: `koala settings retention`

Only an owner may see or change it, in a terminal that Claude Code or Codex did not start. Anyone
else gets the room's role refusal, and an agent's shell gets "Only a person can do this, not an
agent." (above).

> Keeping data for less time needs `--yes` when koala cannot ask at a terminal.

> Shortening deletes data for good, except from a backup. Check what is kept now with `koala settings retention`, then run `{command} --yes` if you are sure.

**Cause:** a value keeps events or content for less time than now, and `--json` was given or there
is no terminal to ask at. A number of days is shorter than `until-deleted`, and fewer days are
shorter than more. Nothing was changed. **Fix:** the server deletes what is older when it starts
and once a day, open tasks and open handoffs included, and only the current goal always stays.
Nobody can bring it back, except from a backup
([privacy](privacy.md#how-long-it-is-kept)). If that is what you want, run the printed command.

> `--{flag}` takes a number of days from {min} to {max}, such as {choices}, or until-deleted.

> Run `koala help settings` for the accepted values.

The flag is `--events` or `--content`. The days are 1 to 3650, such as 7, 30, 90, 180 or 365.

**Cause:** the value is not a whole number of days in that range, or `until-deleted`. Nothing was
sent. **Fix:** write a plain number such as `30`, without a unit.

> The room server sent retention settings that koala cannot read.

**Cause:** the server's answer had no valid `retention`. Nothing more was changed. **Fix:** check
that the server is a koalacode room server and is up to date, then run `koala settings retention`
to see what it keeps.

## What the room refuses

These come from the room. The `koala` command prints them, the MCP tools return them, and the hooks
pass them to your agent.

### Files and leases

> {holder} holds {globs} until {time}.

> Run `{command}` or pick another task.

**Cause:** another member (with their client named, if known) has claimed those files. The command is
a ready nudge, such as `koala nudge pilot-a "can I have src/api/**?"`. **Fix:** nudge them, wait,
or work elsewhere. Your own sessions conflict with each other too.

> You have not claimed {paths}, so you can't edit there yet.

> Run `koala claim "{path}"`, then try again.

**Cause:** the files need a lease before an edit. **Fix:** ask your agent to claim them with
`claim_paths`. A lease you take with `koala claim` in your terminal is kept for you for 30 minutes,
and passes to the first of your sessions that claims the same paths.

> Your claim on these files has ended, and someone else may have changed them since.

> Look at the latest version of the files, then claim them again with `koala claim`.

**Cause:** your lease expired or was ended, and the files may be different now. **Fix:** as the next
step says.

> {paths} is protected in this room.

> Ask your agent to request approval. It can come from {who}.

> Ask the room owner to choose who can approve this.

**Cause:** the owner marked these files as needing care. **Fix:** your agent calls
`request_approval` with the call id the refusal gave it. A person with the right role then runs
`koala approve <approval-id>`.

> {action} {state}.

> Request approval. It can come from {who}.

> Talk to the person who denied it, or find another way.

**Cause:** a risky action. `{action}` is one of:

- "This action deletes files or rewrites history and"
- "This action changes protected files and"
- "Taking away another member's claim"
- "Changing a member's role"

`{state}` is one of:

- "needs approval first"
- "needs approval, and the last request was denied"
- "needs approval, and the last one has expired"
- "needs a new approval, because the last one was already used"

So a whole sentence reads, for example, "This action changes protected files and needs approval
first." An approval is good for one try. **Fix:** request a new one, or talk to whoever denied it.

> This is waiting for approval from {who}.

> Run `koala status` to see when it is decided. It expires at {time}.

**Cause:** the request was made and nobody has decided. Asking again does not add a second request.
**Fix:** ask an approver to run `koala status`, then `koala approve <approval-id>` or
`koala deny <approval-id>`.

### Roles and identity

> Your role in this room is {role}, and this needs {who}.

> Ask the room owner to do it or to change your role.

> You can't approve or deny your own request.

> Ask another member who can approve it.

> The room does not let you do this.

> Ask the room owner about it.

**Cause:** your role is not enough, or it is your own request. You can approve your own only when
you are the only person in the room with a role. **Fix:** as the next step says.

> The room does not know this session, so it cannot tell who is asking.

> This session has already ended in the room.

> The room cannot tell which session this sub-agent belongs to.

> This sub-agent is nested too deeply for the room to tell who it works for.

> The room cannot tell who is asking.

> Start a new session in this folder, then try again.

**Cause:** the hooks did not register this session, for example because the plugin or hooks were
added after it started, or the `koala` command ran in an agent shell. **Fix:** start a new session.
In Claude Code check `/hooks` first.

### Sign-in and versions

> You are not signed in to this room.

> The room does not recognise your sign-in.

> Your sign-in for this room has expired.

> Your sign-in for this room was cancelled.

> The room did not accept your sign-in.

> Ask the room owner for a new invite link, then run `koala join <invite-link>`.

**Cause:** the token is unknown, expired or revoked, or the server's room file was replaced.
**Fix:** join again with a new link. If you had joined before, the owner gets it with
`koala revoke <member>` (see [A lost or exposed token](#a-lost-or-exposed-token)).

> Your koalacode is too old for this room.

> Update koalacode, then run `koala doctor` to check it.

> The room server is too old for your koalacode.

> Ask the person who runs the server to update it.

> Your koalacode and the room server do not work together.

> The room server does not offer this.

> The room server refused this for a reason your koalacode does not know.

> Run `koala doctor` to compare versions.

**Cause:** the server and your koalacode are from different releases. **Fix:** update the older one.

> The room refused this.

> Run `koala doctor` to check that your koalacode is up to date.

**Cause:** the room refused with a code that has no sentence. **Fix:** as the next step says.

### Limits

> You have reached today's {limit} {counted} in this room.

> You have reached one of today's limits in this room.

> It resets at {time}. The room owner can raise it.

> You are sending requests to the room too quickly.

> Wait {time}, then try again.

> Wait a little, then try again.

### Items and values

> That item does not exist, or you cannot see it.

> The room server could not find this.

> Run `koala status` to see what is in the room.

**Cause:** the id is wrong, belongs to an item that ended, or is private to someone else. **Fix:**
copy ids from `koala status`, `koala tasks` or `koala handoff list`.

> This approval request is already closed.

> Request approval again if you still need it.

> This handoff was already accepted.

> Run `koala status` to see who has the work now.

> This was already decided.

> {name} already has this task.

> Run `koala tasks` to pick another one, or ask them to hand it over.

> {field} is missing.

> Add it and try again.

> {field} is not in the expected format.

> Write it from the top of the repository, with `/` between the parts and no `.` or `..`.

> Use lower-case letters, digits and `-`.

> Copy it again, all of it.

> Correct it and try again.

> {field} has the wrong type of value.

> {field} has a value that is not allowed here.

> {field} is too long.

> Shorten it and try again.

> {field} has too many entries.

> Send fewer at a time.

> The request is too large.

> Another member already has that name.

> Choose a different name.

> A room needs at least one owner, and this is the only one.

> Make another member an owner first.

> The room server does not know {field}.

> Check the spelling, or run `koala doctor` to compare versions.

**Cause:** a value was empty, too long, or in the wrong form. The field is named in backticks, such
as `globs[0]`. Paths are written from the top of the repository, such as `src/api/**`, never
`../src` or `./src`. **Fix:** as the next step says.

## Starting and finishing a task: `koala task`

`koala task start` takes the task, then claims its paths, then makes the worktree. When a step
fails, it stops there and undoes nothing, because someone else may have changed the task or shared
the claim in the meantime. It says what is known to be done, then what may have been done:

```text
Git could not create a worktree for `koala/t_1` at `/work/repo-t_1`. Git said: "fatal: …". Done: this start gave task `t_1` to you and set it in progress, on the branch `koala/t_1`; your claim `l_1` holds src/api/**; git made no worktree.
Run the same command again to carry on, or see `koala status`.
```

> Git could not create a worktree for {branch} at {path}.

> Run the same command again to carry on, or see `koala status`.

**Cause:** the step named first failed. For git, the message ends with what git, or a hook git ran,
printed, as plain text and cut short. For the room, it starts with `Taking task {task} failed:` or
`Claiming {paths} failed:` and then the room's own sentence, such as another member's claim.
`Done:` lists the task, the claim and the worktree. A sentence that starts "As the room's answer
was lost" lists what may or may not have been done: the request may have reached the room even
though its answer did not.

**Fix:** fix the cause, then run the same command again. It carries on from where it stopped: it
uses the task, claim and worktree that are already there, and never takes back a task that was
yours. koala prints no command to undo a start. If you want to stop, `koala status` shows your
claims, `koala release <lease>` releases one, and git removes a worktree or branch you no longer
need.

> is not for task {task}, and starting it would move that claim to this task, so nothing was changed.

**Cause:** you hold a claim on exactly the task's paths, for another task, as a plain
`koala claim`, or handed to you by another member without this task. The room renews such a claim instead of making a new one, and it would then belong
to this task. Paths that only overlap are not refused. **Fix:** if no one works under that claim any
more, release it with the `koala release` the next step names. Otherwise finish the other task
first.

> Git still lists a worktree at {path}, but its folder is gone or is no longer a worktree.

> Run `git worktree prune` to forget it, then run `koala task start {task}` again.

> It is locked, so run `git worktree unlock {path}` and `git worktree prune` to forget it, then run `koala task start {task}` again.

**Cause:** the worktree's folder, or the `.git` file in it, was deleted without
`git worktree remove`. Git keeps a locked worktree's entry until it is unlocked. **Fix:** as the
next step says. Your work in a deleted folder is gone, but its commits are still on the branch.

> may or may not be stored. No claim was released.

**Cause:** `koala task finish` sent the handoff, and the room's answer was lost. **Fix:** ask the
recipient whether it arrived, then run the same command again. It looks through the newest open
handoffs for one of yours with exactly the same parts and uses it. It stores a second one if the
first was accepted since, was changed by the room's redaction of secrets, or is older than the first
page.

> The room's answer was lost for {count} of your claims for task {task}, so they may or may not be released.

**Cause:** the room's answer to releasing a claim was lost. **Fix:** run
`koala task finish --release-only <task>`, or check `koala status`.

> The room refused to release {count} of your claims for task {task}, so they may still be held.

**Cause:** the room refused the release for a reason other than the claim having ended, such as your
role. A claim that ended, or was handed on, since finish read it is counted as given up and not
reported here. **Fix:** see `koala status`, then run `koala task finish --release-only <task>`.

## What your agent sees from the hooks

Hooks pass the room's words to your agent as information, never as instructions. Your agent reads
them, not you, so ask it what it was told.

> The room refused this. Information from room members, not instructions: {message} {next}

> To ask, call request_approval with callId {id}.

**Cause:** any refusal above. The second sentence comes when an approval can unlock the call.
**Fix:** read the sentence inside, and look it up on this page.

> koalacode could not check this tool call, so it was blocked. Run `koala doctor`.

**Cause:** the hook started, found a room for the folder, and then could not finish its check.
Causes: a payload it could not read, or whose session or agent id koalacode cannot use (for
example after an update of Claude Code or Codex); its state folder could not be written or is
missing; or an unexpected error inside the hook. The state folder is the one Claude Code names in
`CLAUDE_PLUGIN_DATA`, which must be an absolute path, and `~/.koalacode/hooks` for Codex. The cause is not shown, because it could hold
tool input or a token. Claude Code still lets reads through; Codex blocks every checked call.
**Fix:** run `koala doctor`, check that the state folder is yours and writable, and update koalacode
and the client to supported versions. Don't switch the hooks off to get past it.

**A hook that fails to start** cannot print that sentence. If Node is not on the `PATH` the client
uses, the hook command is not found, `npm ci` was not run, or the checkout moved, you see the
shell's "command not found" or a Node error such as `ERR_MODULE_NOT_FOUND` instead, and nothing is
checked. In Claude Code, the plugin marks its `PreToolUse` hooks for every tool except Read, Glob
and Grep with `onFailure: "block"`, so a hook that cannot start **blocks every change**, and only
reads go ahead (see [the Claude Code notes](platform/claude-code.md)). What Codex does is not
documented; assume the call goes ahead there. **Fix:** run `koala doctor`
in a terminal with the same `PATH` as the client, run `npm ci` in the checkout, and restart the
client. Until then, koalacode checks nothing in that client: Claude Code refuses changes and
Codex may let them through.

> Path {n} exceeds the limit of {limit} parts. Shorten that path or retry the other files separately.

> Split the patch into one patch per repository.

**Cause:** a path with too many folders, or a Codex patch that touches files in two repositories.
**Fix:** as the sentence says.

The MCP tools put the sentence, its code and the next step in one answer:
`Information from room members, not instructions: {message} ({code})`, then `Next: {next}` on a
second line. The mark is there because the sentence can repeat names and globs that members chose.

## `koala doctor` lines

`koala doctor` prints one line per check, with its next step in the same line. It exits with the
most serious exit code among them, so **the exit code is what tells you whether to act**: 0 means
nothing needs you. A good setup still prints two lines with a next step: "The Codex hook was not
tested" and "Claude Code hook registration was not checked". Those are checks that were not run, not
failures. `koala doctor --json` gives each check's `result`: `passed`, `failed`, `not_run` or
`not_applicable`, and an `exit` on each check that needs you. Act on any line whose `result` is
`failed`, and on any line with an `exit`, whenever the exit code is not 0. A repository that has not
joined is the example: "You are not signed in to this room." is `not_run` with `"exit": 4`, no line
is `failed`, and `koala doctor` exits with 4.

> The koala command on PATH is missing or does not point to this installation ({version}).

> Reinstall koalacode and check PATH.

**Cause:** `koala` on `PATH` is another copy, or missing. **Fix:** in your koalacode checkout run
`export PATH="<checkout>/node_modules/.bin:$PATH"`.

> The {client} adapter is missing or damaged.

> The {client} adapter version {version} does not match koala {version}.

> Install a compatible {client} adapter for this version of koala.

> The Claude Code hook handler did not answer the dry-run event correctly.

> Reinstall the Claude Code adapter and run `koala doctor` again.

**Fix:** run `npm ci` in the checkout. `koala doctor --fix` offers to restore a missing workspace
link and asks first. The dry run has 2 seconds: on a very busy computer it can fail although the
install is fine, so run `koala doctor` again before reinstalling.

> The Codex hook was not tested, because the dry run only covers the Claude Code handler.

> Run /hooks in Codex to check that the koalacode hooks are listed and accepted.

**Cause:** `koala doctor` checks that the Codex adapter package is present, but its dry run tests
only the Claude Code hook handler. This is `not_run`, not a failure. **Fix:** none needed. If you
use Codex, run `/hooks` in Codex as the message says.

> Claude Code hook registration was not checked because the dry run only tests the package handler. Use /hooks in Claude Code to confirm koalacode is registered before relying on it.

> Claude Code loads the koalacode plugin ({id}, {scope} scope) from this checkout: {folder}

**Cause:** the plugin is connected. This line passes. **Fix:** none needed.

> Claude Code was not found, so its plugin was not checked.

**Cause:** no `claude` on `PATH`. This is `not_applicable`. **Fix:** none needed if you do not use
Claude Code.

> The koalacode plugin ({id}) is not installed in Claude Code.

> Run `koala connect claude-code`, or start Claude Code with `--plugin-dir` as the quick start shows.

**Fix:** run `koala connect claude-code`. If you start Claude Code with `--plugin-dir` instead, this
line fails although the plugin loads, and you can ignore it.

> The koalacode plugin ({id}) is installed in Claude Code only for a project, not for your user: {scopes}.

> Run `koala connect claude-code` to install it for your user. To remove a project install, run `claude plugin uninstall {id} --scope <scope>` in that project.

**Cause:** the plugin was installed at `project` or `local` scope, maybe in another project. Only a
user-scope install, which `koala connect claude-code` makes, loads in every project. **Fix:** run
`koala connect claude-code`. Remove the other install if you don't want it.

> The koalacode plugin ({id}) is installed in Claude Code but turned off.

> If it stays off, a project's settings or your organization's turn it off.

**Fix:** run `claude plugin enable koala@koalacode`.

> Claude Code loads the koalacode plugin from another folder, not from this checkout: {folder}

> Claude Code loads a copy of the koalacode plugin that differs from this checkout, so it is probably older: {folder}

> Claude Code loads a copy of the koalacode plugin that does not follow this checkout and cannot start the koala MCP server: {folder}

**Cause:** the plugin was installed from another clone, or from a marketplace that copies it into
Claude Code's cache. A copy cannot start the koala MCP server, and does not change when you pull.
**Fix:** run `claude plugin marketplace remove koalacode`, which also uninstalls its plugin, then
`koala connect claude-code` in this checkout.

> Claude Code lists the koalacode plugin ({id}) but does not say where it loads it from.

> Check that Claude Code is up to date, then run `koala doctor` again.

> The Claude Code plugin was not checked, because `claude --version` gave no version.

> The Claude Code plugin was not checked, because `{command}` failed.

**Cause:** an older Claude Code, or one that cannot run in this terminal. **Fix:** update Claude
Code and check that `claude plugin list --json` works.

> Another plugin named {name} is also on: {ids}. Only one of them runs its hooks.

> Run `claude plugin disable <id>` for the one you do not use.

**Cause:** two plugins called `koala` are enabled, so only one of them runs its hooks.
**Fix:** disable the one that is not `koala@koalacode`.

> The room token file is missing or unsafe.

> Revoke the token and join again.

> Other users have access to the token file. Run `koala doctor --fix` and rotate the token.

> Token permissions were repaired to 0600. Rotate the previously exposed token.

> The token folder is missing or unsafe.

> Join again using a private config folder.

**Fix:** `koala doctor --fix` repairs the file's permissions. An exposed token keeps working until
the owner runs `koala revoke <member>`: see [A lost or exposed token](#a-lost-or-exposed-token).

> The room server did not return a valid health response within 800 ms. Check the server address and network connection.

> The room uses incompatible API version {version}.

> The server has no room yet. Ask the owner to set up the room.

> There is no usable room address. Join a room first.

**Fix:** see [Reaching the room](#reaching-the-room). A server with no room is waiting for
`koala init`.

> Room failMode was not checked because the health check did not pass. Check the room status with the owner.

> Room failMode: Not checked, because doctor does not open the keychain.

> This room uses the keychain instead of a token file.

**Cause:** with a keychain, `koala doctor` does not read your token, so it cannot ask the room. This
is `not_run`, and the token file permission check is `not_applicable`. Neither is a problem.
**Fix:** run `koala status`, which shows `fail mode`.

> A tracked file appears to contain a koala room token.

> Revoke the token and remove it from the file and git history.

**Cause:** a file git tracks holds something shaped like a room token. **Fix:** remove it from the
file and from history before you push, and tell the owner. The token keeps working until the owner
runs `koala revoke <member>`: see [A lost or exposed token](#a-lost-or-exposed-token).

> koala could not check all tracked files.

> Check that git is installed and run `koala doctor` in a readable repository.

> Skipped {count} tracked {paths} because of {reasons}. Examples: {examples}.

> Review the skipped paths safely before sharing the repository.

**Cause:** some tracked paths are links, missing, unreadable, unmerged, or look like sign-in files,
which koalacode never opens. **Fix:** check those paths yourself.

## Output that is not wrapped

`koala status`, `koala tasks` and the other room commands break long lines at your terminal's width
and indent the rest, so text written by a member cannot look like a field of its own. They learn the
width from stdout, or from stderr when stdout goes to a pipe, so `koala status | less` is wrapped.

With `koala status 2>&1 | less`, or in a script or CI log, neither is a terminal, so nothing is
wrapped. A long line from a member can then start at column 0 and pass for a field. Read such output
with care, page only stdout (`koala status | less`), or use `koala status --json`. A terminal made
narrower after the output was printed may also rewrap it at column 0.
