# D-103: How the event log is hashed and redacted

- **Status:** Decided, 2026-12-26, by the Room lead (KC-101).

## Context

Brief §12 says that `packages/core` has no I/O, clock or randomness. The hash chain needs SHA-256, and
everything written to the log has to be redacted first.

## Decision

- **Core uses `createHash` from `node:crypto`, and nothing else from Node.** The same input always gives
  the same output, so it is pure in the sense of the brief. It adds no dependency. A test refuses every
  other import.
- **The text that is hashed is canonical JSON (RFC 8785).** Anyone can check an exported log in another
  language. The test vectors were computed with Python.
- **An event is redacted before it is hashed.** Otherwise the stored event would not match its hash.
- **Redaction prefers to remove too much.** When a value might be a secret, it goes. Redaction is a
  safety net. The real protection is that commands, tool input and prompts are never sent at all.
  It knows the common forms only: a secret with no telling name or shape gets through.
  Each rule also reads the original text, so no rule hides a secret from another (KC-118).
- **The chain can't show that events are missing at the end.** A log that was cut short is still a valid,
  shorter chain. Whoever checks a log compares its `lastHash` with one kept somewhere else. The store keeps
  the last hash apart from the events (M3). In an exported log, events after the last signed checkpoint
  could be missing unnoticed.

## Considered

- Writing SHA-256 ourselves: more code to get wrong, for no gain.
- Passing a hash function in: every caller would have to supply it, and could supply the wrong one.
- WebCrypto: it is asynchronous, so every function that seals an event would be too.
