# D-002: How to update a branch that is already pushed

- **Status:** Open. The default below applies until the owner and the Clients lead sign off.
- **Raised by:** Room lead, KC-001.

## Context

The lead prompts say to rebase a finished pull request onto `main` before asking for verification. By
then the branch is already pushed as a draft, so a rebase needs a force push. Brief §12 says the guards
block force pushes. Both cannot hold.

## Options

1. **Merge `origin/main` into the branch.** No force push. The branch history has merge commits, which
   disappear if the owner squash-merges.
2. **Allow `--force-with-lease` on lane branches.** Clean history, but weakens a guard, and a commit
   that was already verified can disappear.
3. **Rebase onto a new branch and open a new pull request.** No force push, but splits the discussion.

## Decision

Proposed: option 1. Rebasing before the first push is still fine. A verification record names a head
SHA, so any update after verification needs a new check of the difference.
