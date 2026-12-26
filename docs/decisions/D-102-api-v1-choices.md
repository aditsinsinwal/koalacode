# D-102: Choices in the v1 contract that the brief leaves open

- **Status:** Decided, 2026-12-26. Proposed by the Room lead, 2026-12-25 (KC-003). The owner agreed
  with all four points under "For the owner" (issue #5). The owner asked for an independent Claude
  verifier to check the contract in place of the Clients lead, which has not started yet.

## Context

Brief §5 gives a minimum set of endpoints and error codes, and lets the Room lead refine it through
the contract process. Writing out every request and response raised questions that the brief does not
answer.

## Decision

- **Three extra error codes.** `notFound`, `alreadyClaimed` (two people take one task) and
  `alreadyDecided` (two people answer one approval). None of the brief's 14 codes fits these, and
  clients need to tell them apart.
- **Extra endpoints.** `POST /v1/room`, `GET /v1/status`, ending a session, breaking a lease, accepting
  a handoff, marking nudges as read, and inviting, revoking and forgetting a member. `/v1/status`
  exists because `/v1/members` is for the owner only, while everyone needs names.
- **Extra event clients.** `cli`, `dashboard` and `server`, next to `claude-code` and `codex`. A person
  using our own tools is not using either agent.
- **A denied tool call is a normal answer.** `POST /v1/decide` returns HTTP 200 with
  `decision: "deny"`. An HTTP error there means that no decision was made.
- **The client classifies a command and never sends it.** The server gets the kind of action, the paths
  and a salted hash.
- **`Koala-Version` states what a request needs**, not how new the client is. Old and new versions then
  keep working together for as long as possible.
- **Codes and parameters are the contract. The wording is not.** Sentences can improve at any time.

## For the owner

Each one says what the contract does. The owner agreed with all four on 2026-12-26.

1. **Approvals have no free-text reason.** Tool input could end up in one, and the brief says never to
   store that. A member explains with a nudge instead.
2. **The addressee of a private item can see it**, as well as the member, owners and operators listed in
   the brief. Otherwise a private nudge could not be read by the person it is for.
3. **A command whose paths are unknown is allowed** if the role allows commands and it is not known to be
   destructive. Refusing it would block most shell commands. The cost is that a command can edit a file
   someone else has claimed. `koala audit` finds that afterwards.
4. **Leases and approvals are visible to every member**, even from a private session. Others have to work
   around them. They show paths, never text.

## Considered

- HTTP 403 for a denied tool call: a proxy error or a lost session would look like a decision.
- Sending the command so the server can classify it: the server would then receive tool input.
- Failing any request whose version differs from the server's: every update would have to reach every
  member at once.
