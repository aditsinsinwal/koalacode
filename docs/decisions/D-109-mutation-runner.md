# D-109. Mutation runner isolation and evidence

**Decided for v1** by the KC-123 implementer in the Room lane.

## Context

Brief §12 requires a failing test for each deliberate gate break. The proof must include
local test edits and leave the checkout intact after interruption.

## Options

- Edit and restore the checkout. A crash can leave broken code behind.
- Create a worktree at HEAD. This misses uncommitted tests and needs Git metadata cleanup.
- Copy the current regular files for each mutant. This costs more file I/O and keeps each
  change independent.

## Decision

Use a fresh copy of tracked and non-ignored new files. Skip links so a write cannot follow
one back to the checkout. Run the full unit baseline once, then the targeted Node test in
each copy. Require a failing test event and exit code 1. A loader failure or a crashed
process alone gives no evidence about the gate.
