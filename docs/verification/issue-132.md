# Verification record: issue #132 (PR #134)

**Verdict: passed** at `1aa6e9d88f9b668175bff460e9d15aad53cb2149`, which contains main `084db6b`.

Checked in a fresh detached worktree by the Room lead, who did not write it, in three rounds: `cff9a8b`, `9a9bfef` and the head. The later rounds read the difference and repeated the checks below.

## Checks at the head

| Check                                                | Result  | Command or reason                                                                                                                      |
| ---------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| typecheck, lint, no-credentials, no-model-calls      | passed  | `scripts/kc verify --only <check>`                                                                                                     |
| hook files are up to date                            | passed  | `npm run check:hooks -w @koalacode/adapter-shared`                                                                                     |
| all tests of cli, mcp and the adapters               | passed  | `node --test --test-concurrency=3 <files>`: 465 pass, 0 fail, 1 skipped                                                                |
| every mutant has its own id and its text occurs once | passed  | own script, 490 mutants                                                                                                                |
| new and changed mutants, applied by hand             | passed  | 16 killed over the three rounds: 9 at `cff9a8b`, 11 at `9a9bfef`, 3 at the head, some more than once                                   |
| `koala join` at a real pseudo-terminal               | passed  | at `cff9a8b`: nothing typed or pasted is shown, Backspace works, Ctrl-C and Ctrl-D end it with exit 2. That code has not changed since |
| `scripts/kc mutants`, full run                       | not_run | the author reports 86 of 86 killed for the touched CLI files                                                                           |
| Linux                                                | not_run | not run here; see the PR's own CI                                                                                                      |

## Blockers, all fixed

1. Lint failed on five new mutants.
2. `cli.send.certificate`, `cli.send.proxy` and `cli.send.hostname` no longer found their text.
3. After the first fix, neither did `cli.indent`.

## Notes

1. `printable` also wrote out the joiners and variation selectors of emoji in notes. Notes and titles now keep them. Paths, globs, names, ids, branches and commands still show every hidden character.
2. The raw-mode reader of `koala join` has no test in the repository, because it needs a real terminal.
3. #135 has a function of its own for hidden characters. The Clients lead plans to merge the two.
