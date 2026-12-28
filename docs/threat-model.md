# Threat model

koalacode is for trusted collaborators. It limits mistakes and makes actions traceable. It does not
defend against a determined, malicious member.

"Test" names the files that check a claim. `not_run` means that no test checks it.
[Privacy](privacy.md) says what is stored and who can see it.

## Prompt injection between members

- **Threat:** handoffs, nudges, tasks and decisions written by one member reach another member's
  agent.
- **What is done:** member text is cleaned of hidden characters, cut to a length, marked as
  information from members and kept inside its place in the brief. No decision about a tool call
  depends on it.
- **What is left:** an agent can still follow what it reads. Marking the text lowers that risk and
  doesn't remove it.
- **Test:** `packages/core/test/render.test.ts`, `packages/core/test/text.test.ts`,
  `packages/adapter-claude-code/test/hooks.test.ts`. Whether a real agent follows such text: not_run

## A member disabling their hooks

- **Threat:** a member turns off their own hooks and edits without a claim or a record.
- **What is done:** nothing prevents it. The code that compares git history with the event log
  exists, but no command uses it yet, so for now nobody is told.
- **Test:** `packages/core/test/audit.test.ts` for the comparison

## Hooks are guardrails

- **Threat:** someone takes the hooks for a security boundary.
- **What is left:** the person who runs Claude Code or Codex can bypass their hooks or switch them
  off. A command can also change files in ways that no hook can recognise. While the server can't be
  reached, the room's setting decides what may still run.
- **Test:** `packages/adapter-claude-code/test/classify.test.ts`,
  `packages/adapter-claude-code/test/gates.test.ts`, `packages/adapter-codex/test/hooks.test.ts`

## Confused deputy

- **Threat:** an agent or sub-agent acts with more rights than the person who asked.
- **What is done:** every tool call is decided with the rights of the person the agent works for. A
  call is refused when that person can't be found.
- **Approvals:** the server refuses a decision that names an agent's session. `koala approve` and
  `koala deny` show the request and ask at a terminal, and refuse without one. The hooks refuse an
  agent's shell command that runs them, also behind `env` or `sh -c`.
- **What is left:** an agent that hides its session counts as its person. The hooks read the text of
  a command, so an alias, a script file or a terminal that the agent controls gets past them. So does
  an agent that reads the token and calls the server itself.
- **Test:** `packages/core/test/resolve.test.ts`, `packages/server/test/http-decide.test.ts`,
  `packages/server/test/http-approvals.test.ts`, `packages/cli/test/decide.test.ts`,
  `packages/adapter-shared/test/people-only.test.ts`

## Cross-member leakage

- **Threat:** private content reaches a member who should not see it.
- **What is done:** one filter is used wherever events and handoffs are read. Nudges have a stricter
  rule: only the sender and the person a nudge is for can read it. Asking for a hidden item gives
  the same answer as asking for one that doesn't exist.
- **Test:** `packages/server/test/http-private.test.ts` on the API,
  `packages/server/test/http-brief.test.ts` on the brief,
  `packages/server/test/dashboard-private.test.ts` on every page of the dashboard

## Stolen room token

- **Threat:** someone uses another member's room token, invite link or dashboard link.
- **What is done:**
  - The token is in the system's keychain, or in a file that only its owner can read. `koala doctor`
    looks for tokens in files that git tracks, but not in older commits.
  - The server stores only hashes of tokens and invites.
  - An invite works once, for up to 72 hours. A dashboard link works once, for up to 5 minutes, and
    its session lasts at most 12 hours.
  - An owner can cancel all of a member's tokens and invites with `koala revoke`. That also ends the
    member's sessions.
- **What is left:** a room token has no end date. It works until someone revokes it. An agent runs
  as its user, so it can read what that user can read, the token included.
- **An owner can act as another member.** An owner can make a new invite for someone who has joined
  already, for a second computer, and can use it themselves. The log then says that the member joined
  again, on the dashboard too, but nobody gets a message about it. The room trusts its owners.
- **Test:** `packages/cli/test/config.test.ts`, `packages/cli/test/doctor-tracked.test.ts`,
  `packages/cli/test/revoke.test.ts`, `packages/server/test/http-secrets.test.ts`,
  `packages/server/test/http-members.test.ts`, `packages/server/test/http-revoke.test.ts`,
  `packages/server/test/dashboard-sign-in.test.ts`

## Network

- **Threat:** traffic is read or changed on its way, or strangers reach the server.
- **What is done:**
  - The server listens only on its own computer unless the person who starts it says otherwise.
  - Other computers need HTTPS from the server itself, with TLS 1.2 or newer and a certificate for
    the host's name ([D-118](decisions/D-118-starting-the-server.md)). `koala`, the hooks and the MCP
    server always check that certificate, also with `NODE_TLS_REJECT_UNAUTHORIZED=0`.
  - Requests are limited for each token, and more strictly for an address without a valid token. One
    address gets at most 150 of the 200 connections.
  - A web page from elsewhere can't use the API or send the dashboard's forms. The dashboard has no
    JavaScript, and its content policy allows none.
- **What is left:** the server isn't made for the public internet. Use a private network. A proxy on
  the same computer isn't supported.
- **Test:** `packages/server/test/start-listen.test.ts`, `packages/server/test/address.test.ts`,
  `packages/server/test/http-host.test.ts`, `packages/server/test/http-limits.test.ts`,
  `packages/server/test/http-lifecycle.test.ts`, `packages/server/test/dashboard-requests.test.ts`,
  `packages/cli/test/http.test.ts`

## A malicious server

- **Threat:** the member who runs the server changes or invents what the room says.
- **What is done:** nothing prevents it. That person can change the database, and can make a new log
  whose hashes fit. The hashes can show accidental damage and careless changes, but only to someone
  who checks the whole log. The server doesn't check it when it starts, and no command does yet. A
  careful forgery doesn't show at all.
- **What it never receives from koalacode:** Claude or ChatGPT credentials, and the text of prompts,
  tool calls and files. It does receive fingerprints, so it can check guesses at a prompt or at what
  a tool was given ([privacy](privacy.md#events)).
- **Test:** `packages/adapter-claude-code/test/hooks.test.ts`,
  `packages/core/test/event-log.test.ts`, and `scripts/kc verify --only no-credentials`

## Reporting

- Report vulnerabilities privately. See [SECURITY.md](../SECURITY.md).
