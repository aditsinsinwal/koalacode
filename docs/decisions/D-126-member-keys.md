# D-126: Each member has their own key for hashes

- **Status:** Decided, 2026-12-28, by the Room lead (KC-147). It came out of the check of the privacy page (#113).

## Context

The log holds a hash of each prompt and of each tool call, keyed with a salt of the room (brief §10). The server gave that salt to
the clients of every member. So any member, also a viewer, could take the hash of someone else's prompt from the log and check guesses at it.
The number of characters, stored beside it, makes guessing easier. The hash of a tool call covers its whole input, so
short file contents could be checked too.

## Decision

1. **The salt never leaves the server.** `POST /v1/sessions` answers with a key for this member: the HMAC-SHA256 of their id, keyed
   with the salt.
2. **The key is the same in all sessions of the member**, with either client. An approval is only for a call of the same person with the same hash, so it
   still works in another session.
3. **The field stays `hashSalt`**, with the same form. Clients change nothing, so the version of the contract stays too.
4. **The hashes are still salted per room**, as the brief asks, because each key comes from the room's salt.
5. **A room that exists already gets a new salt** at its next session. Every member there has the old one, and the ids of members
   are in the log, so keys made from it would be known to all.

## Considered

- One key for each session: an approval asked for in one session would not count in the next.
- A salt that only the server has: it would have to receive the text to hash it, and it must never get that.
- No hash of prompts: the brief asks for one.

## Known limits

- **Whoever has the database can still check guesses**, because it holds the salt and all hashes.
- Hashes made before this change can still be checked with the old salt, by anyone who was given it.
- An agent session that was open during the update keeps the old salt until it starts again. Restart the agents after updating the server.
- After an update, a call that waits for an approval has to ask again once its session has the new key.
