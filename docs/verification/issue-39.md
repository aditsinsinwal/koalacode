# Verification record: Issue #39 (PR #70)

Head SHA: `c10c7671911c471e9e7a7910c19c89497f90d68f`, a detached checkout with a clean tree. It is one commit on `f1d0823` and merges into `main` at `dc6c4fd` without conflict.

## Checks

CI is run 52212306150 on this head SHA, on ubuntu and macos.

| Check                                          | Result  | Command                                                                                     | Reason                                                                                       |
| ---------------------------------------------- | ------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| full verify, local                             | not_run | `scripts/kc verify`                                                                         | machine overloaded; CI results used instead                                                  |
| typecheck                                      | passed  | `npm run --silent typecheck`                                                                | local, exit code 0; CI also passed                                                           |
| lint                                           | passed  | `npx biome check .`                                                                         | local, exit code 0; CI also passed                                                           |
| MCP server tests                               | passed  | `node --import ./scripts/test-setup/no-network.mjs --test packages/mcp/test/server.test.ts` | local, 61 of 61                                                                              |
| unit                                           | passed  | CI job `unit`                                                                               | not run in full locally                                                                      |
| no-credentials, no-model-calls, workflow-rules | passed  | CI jobs of the same names                                                                   | not run locally                                                                              |
| adapter-fixture                                | passed  | CI job `adapter-fixture`                                                                    | not run locally                                                                              |
| mutants                                        | passed  | CI job `mutants`                                                                            | ubuntu log: killed=160, survived=0, timeout=0, error=0; `mcp.decisions` killed               |
| scenario                                       | not_run | `npm run test:scenarios`                                                                    | the PR says no package defines this script; the CI job is green but is not counted as a pass |
| latency                                        | not_run | `scripts/kc bench`                                                                          | the PR says there is nothing to measure yet                                                  |

## Claims checked

- **`list_decisions` was already there:** true. Commit `95a73de` added it and is on `main`. This PR changes no product code.
- **Read-only:** true. It only calls `GET /v1/decisions`, and a viewer can use it. An existing test asserts that it sends no write.
- **Framed as notes from members:** true. An existing stub test checks the header, and that a member's text cannot close the block.
- **A real room:** true. The new test starts the real server on loopback and calls the tool through the MCP server as a viewer.

## Breaks

Each was made alone in a scratch copy. There were no timeouts. The new test caught every one.

| Break                                        | Place                                 | Caught by the new test  |
| -------------------------------------------- | ------------------------------------- | ----------------------- |
| oldest first                                 | `packages/server/src/store/memory.ts` | yes                     |
| server ignores the limit                     | `packages/server/src/rules.ts`        | yes                     |
| server returns limit + 1                     | `packages/server/src/rules.ts`        | yes                     |
| server ignores the cursor                    | `packages/server/src/rules.ts`        | yes                     |
| an entry is repeated                         | `packages/server/src/rules.ts`        | yes                     |
| an entry is skipped                          | `packages/server/src/rules.ts`        | yes                     |
| final cursor is not null                     | `packages/server/src/rules.ts`        | yes                     |
| cursor is always null                        | `packages/server/src/rules.ts`        | yes                     |
| cursor names the next item                   | `packages/server/src/rules.ts`        | yes                     |
| tool drops the whole query (`mcp.decisions`) | `packages/mcp/src/tools.ts`           | yes, and by older tests |
| tool drops only the cursor                   | `packages/mcp/src/tools.ts`           | yes, and by older tests |
| tool drops only the limit                    | `packages/mcp/src/tools.ts`           | yes, and by older tests |

After a merge with `main`, the new mutant matches exactly one place and is counted once.

## Blockers

None.

## Non-blocking findings

1. **Passing `decisionMutants` through `packages/adapter-claude-code/mutants.ts` is no longer needed** since #75. It is harmless, but it conflicts with PR #69 in that file. Removing both added lines there resolves it.
2. **The PR's note about the brief hint is out of date.** `packages/core/src/render-fit.ts:23` already says "Call `list_decisions`.", so that follow-up in the issue is done.
3. **The issue's optional `koala decisions` command is not here.** The PR leaves it to KC-233 (PR #66, still open). This record does not check that PR.
4. **The mutant proves little about the new test,** because older stub tests also kill it. The server breaks above are the evidence that the new test adds something.
5. **There is no KC id** in the branch or commit name, which the work rules expect.

## Scope and hard constraints

The change is one test, one mutant and a header comment. Nothing is outside the issue. It uses loopback and synthetic data only, and adds no model request, credential access or dependency.

## Verdict

**passed**

---

## Merge with main

- **Merge commit:** 6fbbc4759fd2b16e43fb73faa033cd7a4c329fd7, a merge of c10c767 with main at 613b393, made by the Clients lead.
- **Checked by:** the Room lead.
- **Conflicts:** every hand-resolved conflict keeps both sides. The one exception is the import and spread of `decisionMutants`, which aren't needed since #75.
- **Results on the merged tree:** typecheck passes, and 165 of 165 MCP and adapter tests pass. All 177 mutants of all packages have a unique id and a search text that occurs once.
- **Mutant runs on this head:** CI shows them.
