---

name: kc-start
description: Start or resume a koalacode task without re-reading the repository. Use at the start of a session, after a context reset, or when picking up a KC-nnn task or an issue.
---

# Start or resume a task

`AGENTS.md` is already in your context. Do not read it again.

## 1. Find out where the branch stands

Run `scripts/kc next`. It prints the branch, the task, whether the tree is clean, where `origin/main`
is, the last verify of this commit, and one next step. Do that step. Do not work the state out again
with a series of git commands.

A new task gets its own worktree and branch, from a fresh `origin/main`:

```sh
git fetch origin
git worktree add <folder> -b <lane>/KC-nnn-short-name origin/main   # or <lane>/issue-N-short-name
cd <folder> && npm ci
```

## 2. Read only what the task needs

| You need                 | Do this                                                                   | Not this                         |
| ------------------------ | ------------------------------------------------------------------------- | -------------------------------- |
| a brief section          | `grep -n '^## ' docs/brief.md`, then read that range                      | the whole brief                  |
| a route or an error code | search `docs/api-v1.md` for it                                            | the whole contract               |
| an earlier decision      | list `docs/decisions/` and open the one file that applies                 | every decision                   |
| a past task's evidence   | open `docs/verification/<task>.md` only when your task names it           | the folder: 1 MB of old records  |
| an issue or pull request | `gh issue view N`, `gh pr view N --json title,body,files`, `gh pr diff N` | a web page of it                 |
| where something is       | search for the name, then read around the match                           | whole files, one after the other |

## 3. Work in the short loop

1. Write the failing test, then the code.
2. `scripts/kc test <file or folder>` runs just those tests. It prints one line of totals and only
   the tests that failed, and it fails a test file that holds no tests.
   `scripts/kc verify --only typecheck` and `--only lint` take seconds; `npm run format` fixes
   formatting.
3. Commit as `KC-nnn: <summary>` or `Issue #N: <summary>`.
4. `scripts/kc verify --fast` on the commit. It leaves out only `mutants`.
5. If you added or touched a gate, `scripts/kc mutants --only <pattern>` runs the breaks for it.

Do not run the full `scripts/kc verify` as the author. CI runs every check on every push, and the
verifier runs them once more. The full run takes several times as long as the fast one.

When a check fails you get the failing tests, or the end of the output, and the path of a log. Search
that log for what you need. Do not print it.

## 4. Sub-agents

A sub-agent starts with nothing and reads its way in, so it costs more than it saves on a small
change. Use one when the work reads much and returns little (research, a wide search), or when two
tasks can run side by side in two worktrees.

- `researcher`, `implementer`, `test-writer` and `docs-writer` run on a cheaper model. `verifier`
  runs on yours. Ask for a stronger model for one task only when it is hard to get right: a contract
  change, concurrency, anything near brief §2 or §9.
- Give it what you already know, so it does not search again:

```text
Task: KC-nnn, <one sentence>.
Worktree: <path>. Branch: <name>.
Read: brief §<n>, <file>:<lines>.
Change: <files>. Do not touch: <files>.
Done when: `scripts/kc test <file>` passes and `scripts/kc verify --fast` passes.
```

## 5. When the work is done

Use the `kc-ship` skill. To check another lane's pull request, use `kc-verify-pr`.
