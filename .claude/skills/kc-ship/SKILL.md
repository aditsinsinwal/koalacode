---

name: kc-ship
description: Push a finished koalacode task and open its draft pull request, with only the checks an author needs. Use when the change is committed and ready for the other lane to verify.
---

# Ship a task

1. Run `scripts/kc next`. Go on when the step is `push`. On `commit`, `verify` or `fix`, do that
   first: `scripts/kc verify --fast` must pass on the commit you push.
2. If the change adds or touches a gate, run `scripts/kc mutants --only <pattern>` and keep the
   output as gate-failure evidence. A new gate needs a break in its package's `mutants.ts`.
3. Push the branch: `git push -u origin <branch>`. Never `main`, never with force. A branch that is
   already pushed is updated by merging `origin/main` into it.
4. Draft the body in a temporary folder outside the repository, fill in what it leaves open, and
   open the pull request as a draft against `main`:

   ```sh
   scripts/kc handoff > <temp>/body.md
   gh pr create --draft --base main --title "<KC-nnn or Issue #N>: <summary>" \
     --body-file <temp>/body.md --label lane:<lane> --label verify-request
   ```

   `handoff` takes the check results from the last verify of this commit. After `--fast`, the
   `mutants` row says `not_run` and why. Leave it so: CI runs it.
5. Look at CI once it has finished: `gh pr checks <number>`. Do not wait in a loop.
6. For a failed job, `gh run view <run id> --log-failed` prints the failing tests or the end of the
   output, not the whole log. Everything the check wrote is in the step after it in the same job.
7. Stop here. The other lane verifies, and only the owner merges. Do not write the verification
   record for your own change.
