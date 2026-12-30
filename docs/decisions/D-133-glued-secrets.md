# D-133: Secrets that are glued to another secret

- **Status:** Decided, 2026-12-30, by the Room lead (KC-163, issue #53).

## Context

A known token counts only at the start of a word, so that `ri` + `sk-…` in ordinary text stays (D-103).
A token that touches the secret before it has no such start. Either the first match ends in the middle
of it, as in `ghp_<20 characters>sk-ant-…`, or a letter or `-` is right before it. Part of it, or all
of it, stayed.

## Decision

- **Next to a secret, no start of a word is needed.** After all other rules, a token counts when it
  starts inside a secret that is removed, or right after one with only `-` and `_` between them. It then
  counts as such a secret for the token after it.
- **Each kind of token is described once:** its start, the characters after it, how many it needs, and
  what follows. The patterns are built from that and are the same as before.
- **Each scan of the text stays linear.** Starts in the same run of characters end at the same place,
  so that place is looked for once, and only the part that isn't covered yet is kept. The tokens found
  are sorted once.

A text without a secret takes the same path as before.

## Known limits

- A token right after an ordinary letter or digit still stays, as in `xghp_…`. Removing it would also
  remove parts of ordinary words.
- A token that starts inside a secret takes the words with hyphens after it along: all of
  `ghp_<20 characters>xoxb-release-notes-draft` is removed (KC-164). They can't be told apart from the
  rest of a token, and removing too much is the safer mistake.
- Only kinds that their first characters give away count, not a `Bearer` value or a password.

## Considered

- **Dropping the start of a word everywhere.** It removes ordinary text such as long names with `task-`
  or `risk-` in them.
- **Letting the patterns start again inside a match.** On a text of repeated starts that takes
  quadratic time. The speed tests caught this in the first version of this change.
