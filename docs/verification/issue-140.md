# Verification record: issue #140 (#141) at 17fd54a

**Verdict: passed by reading. Tests are left to CI.** Head checked: `17fd54a09b7bf938ec292872bc0ccf6abd1395ca`, which contains main 86852e4. The checker is the Clients lead, who did not write this code. The owner asked for no local runs on this machine, so this comes from reading the diff against main.

## What was checked

- **`scripts/kit/mutants.ts`:** the baseline `npm test` gets `BASELINE_MS` (10 minutes) in place of 180,000 ms. Nothing else in the runner changes. The CI job's limit is `timeout-minutes: 45` (ci.yml:31), so a 10-minute baseline still leaves room for the mutants.
- **`http-decide.test.ts`, "a log of 20,000 events…":**
  - It now compares the fastest single decision of 20, before and after the 20,000 events. Before, it compared the total time of 20.
  - The limit goes from `5 × empty + 500 ms` for 20 calls to `5 × empty + 25 ms` for one call, which is the same 25 ms for each decision.
  - A slow query slows every call, so the fastest one still shows it. A busy machine slows only some calls, so the fastest one doesn't. That keeps the test just as sensitive and makes it steadier under load.
- **Mutants:** no mutant's test depends on this timing test. The `http-decide` mutants target write-count and write-used.
- **No product code changed.**

## Nit (not blocking)

- Both changed header comments are over 100 columns. The old ones were too.

## Results

| Check                                 | Result                                                             |
| ------------------------------------- | ------------------------------------------------------------------ |
| Reading of the diff against main      | passed                                                             |
| Local tests, typecheck, lint, mutants | not_run: the owner asked for no local runs on this machine for now |
| GitHub Actions at 17fd54a             | 7 passed and 11 pending when this was written; CI decides          |
