# D-002: How to update a branch that is already pushed

- **Status:** Decided, 2026-12-25.
- **Decided by:** the owner, in
  [a comment on PR #2](https://github.com/aditsinsinwal/koalacode/pull/2#issuecomment-8070302175).
  Proposed by the Room lead. The Clients lead's sign-off is not recorded yet.
- **Raised by:** Room lead, KC-001.

## Context

The lead prompts said to rebase a finished pull request onto `main` before asking for verification. By
then the branch is already pushed as a draft, so a rebase needs a force push. Brief §12 says the guards
block force pushes. Both cannot hold.

## Options

1. **Merge `origin/main` into the branch.** No force push. The branch history has merge commits, which
   disappear if the owner squash-merges.
2. **Allow `--force-with-lease` on lane branches.** Clean history, but weakens a guard, and a commit
   that was already verified can disappear.
3. **Rebase onto a new branch and open a new pull request.** No force push, but splits the discussion.

## Decision

Option 1: merge `origin/main` into the branch, and never force push. Rebasing before the first push is
fine. The owner squash-merges. A verification record covers one head SHA, so any later commit needs a
check of the new difference.
