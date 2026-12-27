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
4. **Only the session itself, or its person outside a session, may name it in the path.** Another session in
   `Koala-Session` is `invalidInput`, `not-allowed`. A session of another member, or an unknown one, is
   `principalUnresolved`.
5. **Ending an ended session succeeds**, records nothing and returns no leases. Hooks have little time at the end
   and may send it twice.
6. **A sub-agent needs a session that has not ended.** Its parent must be a sub-agent of the same session, and the limit of
   8 levels counts when it is registered. Otherwise the answer is `principalUnresolved`.
7. **The session is the actor of `session.started` and `session.ended`**, whoever sends the request. So a private session's
   start and end are private too.
8. **Revoking a member ends all their sessions**, with a `session.ended` each, before `member.revoked`. After a new invite
   they start again with a resume.
9. **The model, worktree and branch of a session are not stored.** Nothing reads them yet. Each event has its own model.
10. **A session that was never ended stays open.** It holds nothing: its leases expire by themselves.

## Considered

- Ending sessions after a time without requests: a long pause for thought would look like an end.
