# Verification record: KC-117, merge of `main`

- **Head SHA:** `b66f093efb4d7c88b2cbfcb5bc5e088dc00dd15c` (previous passing record: `bf51216`)
- **Date:** 2026-12-26
- **Platform:** macOS arm64, Node 22.23.5
- **Verifier:** the Clients lead, which wrote none of this code
- **Verdict:** **passed.** No blocking findings.

## What changed since the record

- Merge `b66f093` of `main` (3ec753e). `git show --remerge-diff` shows two conflicts: `packages/core/mutants.ts` keeps both sets of mutants, and the pending list in `scripts/kit/mutants.ts` keeps only "channel filter on each read path" (KC-112).
- The other new commit adds the KC-117 record.

## Checks

`npm ci` and `scripts/kc verify` exited 0 (1802 unit tests passed; 65 mutants killed, 0 survived).

| Check           | Result  | Command                                                 | Reason                                                                          |
| --------------- | ------- | ------------------------------------------------------- | ------------------------------------------------------------------------------- |
| lint            | passed  | `npm run --silent lint`                                 | exit code 0                                                                     |
| typecheck       | passed  | `npm run --silent typecheck`                            | exit code 0                                                                     |
| unit            | passed  | `npm test --silent`                                     | exit code 0                                                                     |
| no-credentials  | passed  | `scripts/kc verify --only no-credentials`               | 284 files scanned                                                               |
| no-model-calls  | passed  | `scripts/kc verify --only no-model-calls`               | 284 files scanned                                                               |
| workflow-rules  | passed  | `scripts/kc verify --only workflow-rules`               | 284 files scanned                                                               |
| adapter-fixture | passed  | `npm run test:fixtures -w packages/adapter-claude-code` | exit code 0                                                                     |
| scenario        | not_run | `npm run test:scenarios`                                | no package defines a `test:scenarios` script yet (Clients lane, packages/evals) |
| mutants         | passed  | `scripts/kc mutants`                                    | exit code 0                                                                     |
| latency         | not_run | `scripts/kc bench`                                      | there is no server to measure yet (KC-115)                                      |

## Gate-failure evidence

The 65 mutants from both sides of the merge were all killed. No code changed by hand.
