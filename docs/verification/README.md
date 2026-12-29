# Verification records

One record per task, `KC-nnn.md` or `issue-N.md`, written by a verifier who did not write the code.
Start one with `scripts/kc record <task>`. It takes the results from a full `scripts/kc verify` of
the same commit on a clean tree, and runs the checks itself when there is none or with `--fresh`.
