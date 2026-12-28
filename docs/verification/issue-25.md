# Verification record: Issue #25 (PR #74)

## Head

`9962cb88b2ffd991632466c9f385373e4cf1a54a`, clean tree, `README.md` only (+7 −1). It merges with `main` at `dc6c4fd` without conflicts.

## Checks

| Check                                                                                           | Result         | Command or source                                    | Reason                                                                                                                 |
| ----------------------------------------------------------------------------------------------- | -------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| lint, typecheck, unit, no-credentials, no-model-calls, workflow-rules, adapter-fixture, mutants | passed         | CI run 52212658936, same head                        | Green on ubuntu and macos                                                                                              |
| scenario                                                                                        | not_run        | same run                                             | The CI job is green, but the pull request says that no package defines `test:scenarios` yet                            |
| latency                                                                                         | not_run        | `scripts/kc bench`                                   | The pull request says there is nothing to measure yet                                                                  |
| Full `scripts/kc verify` by the verifier                                                        | not_run        |                                                      | Results taken from CI, as agreed                                                                                       |
| Both links                                                                                      | passed         | `test -s` and `git ls-files` on both targets         | `docs/how-it-works.md` and `docs/glossary.md` are tracked and not empty                                                |
| "Room notes shown to a member's agent also reach that member's model provider"                  | passed         | Read the shared hook code and `docs/how-it-works.md` | The hooks add the brief and nudges to the agent's context                                                              |
| "The room stores tool names, branch and worktree names, commit identifiers and model names"     | passed         | Read `events.ts`, `migrations.ts`, `store/memory.ts` | Tool and model names are in events. Branch names are in tasks and handoffs. Worktree names and commits are in handoffs |
| Repeats the known mistake in `docs/privacy.md` ("Nothing leaves the machines in the room")      | passed         | Read                                                 | It doesn't. It says the opposite about notes                                                                           |
| README part of issue #25                                                                        | passed         | Read the issue                                       | Both links are there. The `docs/privacy.md` part belongs to KC-140                                                     |
| Security statement required by brief §9                                                         | **failed**     | Read the diff against the brief                      | Removed (B1)                                                                                                           |
| Gate-failure evidence                                                                           | not_applicable |                                                      | Documentation only                                                                                                     |

## Blockers

- **B1. `README.md:52-53`: the change removes a warning that the brief requires.** The old line was "Room members should be trusted collaborators. What they write reaches your agent." Brief §9 lists prompt injection between members as a threat and says: "The README says members should be trusted collaborators." The new line is about who may read your notes. It no longer says that other members' text reaches your own agent, which is still true. The issue didn't ask for this removal.

## Non-blocking findings

- **N1. `README.md:54-55`:** the list is true but reads as if it were complete. The room also stores file paths inside the repository, times, keyed hashes, and the text of goals, decisions, tasks, handoffs and nudges. File paths matter most here, because the next sentence tells people which names to keep free of sensitive information.
- **N2.** The README doesn't say what the room doesn't store: prompts, tool input and output, and file contents. The linked "How it works" page does.

## Verdict

**failed**

---

# Verification record: Issue #25 (PR #74), re-check

## Head

`a352e1bf4d9696fb0aa3389e0aefa6d35819963f`. The Clients lead wrote the fix. The Room lead checked it and wrote none of it. The earlier record covered `9962cb8`.

## Commits since the earlier record

- `5d99f86` merges `main` at `8db1f47` (#76). `git show --remerge-diff` is empty, so nothing was changed by hand.
- `a352e1b` changes only the "Security" list in `README.md`. I read all of it.

The whole pull request changes only `README.md`.

## Checks

| Check                                                                                           | Result         | Command or source                | Reason                                                                           |
| ----------------------------------------------------------------------------------------------- | -------------- | -------------------------------- | -------------------------------------------------------------------------------- |
| lint, typecheck, unit, no-credentials, no-model-calls, workflow-rules, adapter-fixture, mutants | passed         | CI run 52220475921, same head    | Green on ubuntu and macos                                                        |
| scenario                                                                                        | not_run        | same run                         | The CI job is green, but no package defines `test:scenarios` yet                 |
| latency                                                                                         | not_run        | `scripts/kc bench`               | Not part of a documentation change                                               |
| Full `scripts/kc verify` by the verifier                                                        | not_run        |                                  | Results taken from CI, as agreed                                                 |
| B1, the warning that brief §9 requires                                                          | passed         | `git diff origin/main...a352e1b` | The line isn't in the difference any more: it is word for word the one on `main` |
| N1 and N2, what the room stores and doesn't                                                     | passed         | Read                             | The text is the one the earlier record recommended                               |
| Both links                                                                                      | passed         | Read                             | Unchanged since the earlier check                                                |
| Gate-failure evidence                                                                           | not_applicable |                                  | Documentation only                                                               |

## Blockers

None.

## Non-blocking findings

None.

## Verdict

**passed**
