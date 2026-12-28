# Verification record: issue #108 (PR #137)

**Verdict: passed** at `078a4fb4ccd72604c310f3045bad530e657b984d`, based on main `541399d`.

Checked by the Room lead, who did not write it, by reading the whole change. No tests ran here at the moment, so the results are those of GitHub Actions on this head.

## Checks

| Check                             | Result             | Command or reason                                                                                            |
| --------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------ |
| CI, 17 of 18 jobs                 | passed             | GitHub Actions                                                                                               |
| CI, mutants on macOS              | not_run yet        | still running when this was written. It has to pass before the merge                                         |
| behaviour for people is unchanged | passed, by reading | `koala` passes no `timeoutMs`, so the hook probe keeps its 2 seconds, and health and status their 800 ms     |
| the deadlines are still tested    | passed, by reading | the tests check that 800 ms is asked for once and twice, and expire exactly the health or the status request |
| under load, as in the issue       | not_run            | no local runs at the moment                                                                                  |

## Notes

1. The tests no longer wait for a real deadline. They rely on `AbortSignal.timeout` of Node.
2. No mutant changes the 800 ms. The tests check the number itself.
