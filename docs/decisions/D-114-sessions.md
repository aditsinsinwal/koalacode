# D-114: Starting, resuming and ending sessions

- **Status:** Decided, 2026-12-27, by the Room lead (KC-114).

## Context

An agent session is known by an id that its own client chose. The contract leaves open what happens when an id comes
back with other details, and what the end of a session, or of a member's access, does to the rest.

## Decision

1. **A session keeps its client.** The same id with another client is `invalidInput` for `client`, `not-allowed`.
2. **On a resume, `channel` changes the channel of later events** when it is sent. Without it the channel stays. Events
   that are already recorded keep theirs.
3. **A resumed session gets back no leases.** Those kept as `pending` are claimed again, with a new fence.
4. **Only the session itself with its sub-agents, or its person outside a session, may name it in the path.** Another session in
   `Koala-Session` is `invalidInput`, `not-allowed`. A session of another member, or an unknown one, is
   `principalUnresolved`.
5. **Ending an ended session succeeds**, records nothing and returns no leases. Hooks have little time at the end
   and may send it twice.
6. **A sub-agent needs a session that has not ended.** Its parent must be a sub-agent of the same session, and the limit of
   8 levels counts when it is registered. Otherwise the answer is `principalUnresolved`. So is an id that a sub-agent of
   another session has. A known sub-agent sent again changes nothing, whatever its parent.
7. **The session is the actor of everything these three endpoints record**, whoever sends the request: its start and end, its
   sub-agents, and what happens to its leases. The client is the session's too, and the model of `session.started` is the one in
   the body. So nothing about a private session is recorded as shared. A resume that changes the channel changes it first.
8. **Revoking a member ends all their sessions**, with a `session.ended` each, before `member.revoked`. The session is the
   actor there too. After a new invite
   they start again with a resume.
9. **The model, worktree and branch of a session are not stored.** Nothing reads them yet. Each event has its own model.
10. **`GET /v1/status` lists active members only**, and answers an agent session like its person.
11. **A session that was never ended stays open.** It holds nothing: its leases expire by themselves.
12. **An id that redaction would change is refused** as `bad-format`, everywhere. The client chooses the ids of sessions, sub-agents and
    calls, members see them, and the log would have another one than the store. Of 600,000 random ids in the usual forms
    (UUID, `toolu_…`, `call_…`, ours) redaction changed 2, both random text of 64 characters.

## Known limits

- `GET /v1/status` has no limit on its size.
- The number of sessions and sub-agents of a member has no limit but the request rate. Requests look up only their own.

## Considered

- Ending sessions after a time without requests: a long pause for thought would look like an end.
