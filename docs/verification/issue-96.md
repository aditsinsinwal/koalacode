# Verification record: issue #96 (PR #120)

**Verdict: passed.** Head verified: `46066f26fcc95074d4637edb6b556e07fd21c305`, in a detached worktree. The verifier did not write this code. The pull request adds a test and a mutant and changes no product code.

| Check                                             | Result  | Command                                                                                | Reason                                                                            |
| ------------------------------------------------- | ------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| The claim that nothing had to be fixed            | passed  | read `main.ts` and `roomError` in `errors.ts`                                          | a refusal for an unknown session gives exit 1, and `main.ts` passes it on         |
| The new test                                      | passed  | `node --test packages/cli/test/refusal.test.ts`, three times                           | 1 passed each time, in about 3 s                                                  |
| Mutant `cli.refusal-exit`                         | passed  | `scripts/kc mutants --only cli.refusal`                                                | killed                                                                            |
| A break of our own                                | passed  | let an unknown session exit with 0 in `roomError`                                      | the test fails. Restored                                                          |
| With current `main` (`7edd781`) merged in         | passed  | merged in the worktree only, then the test, typecheck and a script over all mutant ids | no conflict, 1 passed, exit 0, every id different and each search text found once |
| Typecheck, lint                                   | passed  | `npm run typecheck`, `npx biome ci .`                                                  | exit 0, one known info                                                            |
| Other tests and mutants, full `scripts/kc verify` | not_run |                                                                                        | only a test changed. CI runs them                                                 |

## Notes, none blocking

- The exit 0 in issue #96 could not be reproduced. A pipe after the command would explain it, because the shell then reports the exit of the last program. That is a guess.
- The child processes in the test have no time limit of their own, so one that hangs would hang the test.
- The branch needs current `main` before it is merged.
