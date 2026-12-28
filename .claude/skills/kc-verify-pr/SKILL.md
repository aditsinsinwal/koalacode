---

name: kc-verify-pr
description: Verify another lane's koalacode pull request and produce its verification record, running the full checks once. Use when a pull request is labelled verify-request and you did not write it.
---

# Verify a pull request

You verify only what another lane wrote. If any of the code is yours, stop and say so.

1. Get the facts, not the web page:
   `gh pr view <n> --json title,body,headRefOid,headRefName,labels,isDraft,files`.
2. Check out the exact head in a worktree of its own:

   ```sh
   git fetch origin pull/<n>/head
   git worktree add --detach <folder> <headRefOid>
   cd <folder> && npm ci
   ```

3. Start `scripts/kc verify` in the background now. It runs every check, takes several minutes, and
   prints only what failed. Do not trust the results in the pull request.
4. While it runs, read every line of the diff once: `gh pr diff <n>`, or for a large change
   `git diff origin/main...HEAD -- <path>` one path at a time. Read the task and the brief sections
   it cites, not the whole brief.
5. For each gate the change adds or touches, break it in a throwaway copy outside the worktree and
   confirm that a test fails. Write what you did and saw to an evidence file outside the repository.
6. Look for what is missing: rejections without a test, claims without evidence, scope beyond the
   task, anything near brief §2. Write the findings to a file, each marked blocking or non-blocking,
   with `file:line`.
7. `scripts/kc next` says `record` once every check has run on this commit. A check that failed is
   a finding, and the record says so. Then:

   ```sh
   scripts/kc record <task> --stdout --verifier <lane> --evidence <file> --findings <file>
   ```

   It uses the run from step 3 and does not run the checks again, and the record's "Checks run" line
   gives the time of that run. It runs them itself when the commit or the tree has changed since, or
   with `--fresh`.
8. Post the record as a comment on the pull request. The author's lane adds it to its branch as
   `docs/verification/<task>.md`. Never push to another lane's branch, and never merge.

## A second check of the same pull request

- Read only what is new: `git diff <the SHA you verified>..<new head>`.
- Run `scripts/kc verify` again in full. A result belongs to one commit.
- Remove the worktree when the pull request is merged or closed: `git worktree remove <folder>`.
