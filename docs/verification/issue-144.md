# Issue #144: verification

Posted on #146 by the Room lead, and copied unchanged apart from the level of its heading. The second part covers the commit that was merged.

## Verification record: issue #144 (PR #146)

**Verdict: one change requested** at `c83a3827f84566dcde619891c4fe96579b1fbdf0`. Everything else is right.

Checked by the Room lead, who did not write it, by reading the whole change and the code around it. No tests ran here, and CI was still running.

## To change

`docs/troubleshooting.md:904`, the introduction to "`koala doctor` lines", still says: 'A good setup still prints three lines with a next step: "koalacode has no Codex adapter yet" twice, and …'. It is two lines now, and that sentence is gone. The sentence breaks across two lines there, so `git grep` for "no Codex adapter" doesn't find it. The troubleshooting test reads only lines that start with `> `, so CI won't find it either.

## Checked

| Claim                                                              | Read in                                                                                                                            | Result                                          |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| The Codex adapter gets the same check as Claude Code's             | `install.ts`: the loop has no special case left, and `adapter-codex` has a name, a version and `src/index.ts` as `adapter()` needs | passed                                          |
| `doctor.test.ts`: `codex adapter` is `passed`                      | the test uses the real packages, both linked at 0.0.0                                                                              | passed                                          |
| `doctor.test.ts`: `codex hook` is `not_run`, with the new text     | `hooks.ts` returns it for every adapter but Claude Code's                                                                          | passed                                          |
| `doctor-install.test.ts`: `not_applicable`                         | the sandbox has only its own folder on PATH, without `codex`, and its workspace has no Codex adapter                               | passed                                          |
| A good setup still exits with 0                                    | the new rows have no `exit`                                                                                                        | passed                                          |
| `--fix` can now restore the Codex link too                         | `restore` takes the name, and asks first                                                                                           | passed, by reading. No test covers it for Codex |
| The new quotes in the troubleshooting page are printed by the code | `hooks.ts`, word for word                                                                                                          | passed                                          |
| The sentence about D-126                                           | it matches the decision: one key for each member, and the database has them all                                                    | passed                                          |
| The list of commands in `packages/cli/README.md` is complete       | compared with `COMMANDS`: all 22, `help` aside                                                                                     | passed                                          |
| Mutants                                                            | 585, unique, each text found once                                                                                                  | passed                                          |
| `check:hooks`, and biome on the changed files                      | exit code 0                                                                                                                        | passed                                          |

## Notes, not blocking

- `docs/how-it-works.md` links to `README.md#still-missing`. That heading comes with #145, so #145 should merge first.
- The PR has no `lane:clients` label.
- A doctor check of a missing or mismatched Codex adapter has no test. The code is the same as for Claude Code.

**Passed** at `5421ca9edc5cbc5c2d5c932a55b8c857bd5aa1cf`, by reading, on the condition that CI is green there, `unit` included. Checked by the Room lead.

The one new commit changes only the introduction to "`koala doctor` lines" in `docs/troubleshooting.md`, and it now names the two lines that a good setup prints. Nothing else changed since `c83a382`, so the rest of my record above still holds. A search that joins broken lines finds one more mention, in `docs/manual-checks/kc-900.md`: doctor "may still say that there is no Codex adapter". That is outdated too, but harmless, and can follow later. It should merge after #145.
