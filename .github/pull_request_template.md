<!-- `scripts/kc handoff` drafts this. One task per PR, against main, as a draft. -->

## Task

KC-nnn:

## What changed

## Checks

Results are `passed`, `failed`, `not_run` or `not_applicable`. Give the commit you ran them on.

| Check           | Result | Command                                    | Reason |
| --------------- | ------ | ------------------------------------------ | ------ |
| lint            |        | `scripts/kc verify --only lint`            |        |
| typecheck       |        | `scripts/kc verify --only typecheck`       |        |
| unit            |        | `scripts/kc verify --only unit`            |        |
| no-credentials  |        | `scripts/kc verify --only no-credentials`  |        |
| no-model-calls  |        | `scripts/kc verify --only no-model-calls`  |        |
| workflow-rules  |        | `scripts/kc verify --only workflow-rules`  |        |
| adapter-fixture |        | `scripts/kc verify --only adapter-fixture` |        |
| scenario        |        | `scripts/kc verify --only scenario`        |        |
| mutants         |        | `scripts/kc verify --only mutants`         |        |
| latency         |        | `scripts/kc verify --only latency`         |        |

## Gate-failure evidence

For each gate this PR adds or changes, show the test failing against a broken build.

## What to verify

## Decisions and open questions
