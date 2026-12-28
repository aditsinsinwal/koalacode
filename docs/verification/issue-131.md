# Verification record: issue #131 (PR #135)

**Verdict: passed** at `5756acdd9daad200fd4f53a53f5ece77b7dc0f42`, which contains main `4af425e`.

Checked in a fresh detached worktree by the Room lead, who did not write it. The first round was at `1d5ecd8` and had one blocker. The second read the difference and repeated the checks below at the head.

## Checks

| Check                                                                                        | Result  | Command or reason                                                                                                                                              |
| -------------------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| typecheck, lint, no-credentials, no-model-calls                                              | passed  | `scripts/kc verify --only <check>`                                                                                                                             |
| hook files are up to date                                                                    | passed  | `npm run check:hooks -w @koalacode/adapter-shared`                                                                                                             |
| related tests: decide, everyday, refusal, framework, people-only, gates and both hooks files | passed  | `node --test --test-concurrency=2 <files>`, 141 pass, 0 fail                                                                                                   |
| every mutant has its own id and its text occurs once                                         | passed  | own script, 510 mutants                                                                                                                                        |
| new mutants, applied by hand                                                                 | passed  | all 19 killed. 15 were applied at `1d5ecd8`. At the head: the 4 added since (3 for `env` and versions, and `cli.decide.ignorable`) and 3 of the first 15 again |
| 39 command lines of my own, 11 harmless ones                                                 | passed  | see Notes 1 and 2                                                                                                                                              |
| the whole client run, `scripts/kc mutants`, `scripts/kc verify`                              | not_run | they run into time limits on this busy machine                                                                                                                 |
| Linux                                                                                        | not_run | not run here; see the PR's own CI                                                                                                                              |
| a real agent in Claude Code or Codex                                                         | not_run | tests make no model calls                                                                                                                                      |

## Blocker, fixed

- `visible` left U+3164, U+115F, U+034F and U+FE0F as they are, so one path could pass for another in the request a person approves. They are now written out, with a test and a mutant.

## Notes

1. **Not seen by the hooks:** `bash <<< "…"`, `echo "…" | sh`, `echo approve x | xargs koala`, `$(which koala) approve x`, a variable for the name, and `python3 -c`, `node -e` or `expect -c`. The troubleshooting page says that this reads command text and is not a security boundary. A terminal that the agent controls also gets past the question in `koala approve`.
2. **Refused although harmless:** `echo koala approve`, `git log --grep koala init`.
3. `koala handoff send` gets past the hooks and is refused by `koala` itself. The troubleshooting page says so.
4. #134 adds a function for the same characters. Its author plans to merge the two.
