# Verification record: Issue #51 (PR #69)

Head SHA: `3d8ae33867f0cdafd817c1fbd08ae5e6329328c2`, a detached checkout with a clean tree. It is one commit on `f1d0823` and merges into `main` at `dc6c4fd` without conflict.

## Checks

CI is run 52212289742 on this head SHA, on ubuntu and macos.

| Check                                          | Result  | Command                                                                                                    | Reason                                                                                       |
| ---------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| full verify, local                             | not_run | `scripts/kc verify`                                                                                        | machine overloaded; CI results used instead                                                  |
| typecheck                                      | passed  | `npm run --silent typecheck`                                                                               | local, exit code 0; CI also passed                                                           |
| lint                                           | passed  | `npx biome check .`                                                                                        | local, exit code 0; CI also passed                                                           |
| Claude Code gate tests                         | passed  | `node --import ./scripts/test-setup/no-network.mjs --test packages/adapter-claude-code/test/gates.test.ts` | local, 4 of 4                                                                                |
| Codex hook tests                               | passed  | `node --import ./scripts/test-setup/no-network.mjs --test packages/adapter-codex/test/hooks.test.ts`       | local, 26 of 26                                                                              |
| unit                                           | passed  | CI job `unit`                                                                                              | not run in full locally                                                                      |
| no-credentials, no-model-calls, workflow-rules | passed  | CI jobs of the same names                                                                                  | not run locally                                                                              |
| adapter-fixture                                | passed  | CI job `adapter-fixture`                                                                                   | not run locally                                                                              |
| mutants                                        | passed  | CI job `mutants`                                                                                           | ubuntu log: killed=161, survived=0, timeout=0, error=0; both new mutants killed              |
| scenario                                       | not_run | `npm run test:scenarios`                                                                                   | the PR says no package defines this script; the CI job is green but is not counted as a pass |
| latency                                        | not_run | `scripts/kc bench`                                                                                         | the PR says there is nothing to measure yet                                                  |

## Behaviour checked with extra probes

- **Boundary:** 64 parts is sent to the room. 65 parts is denied and no decision request is sent.
- **Claude Code:** this holds for Edit, Write, NotebookEdit, Read, Grep, Glob and a plain `rm`.
- **Codex patches:** it holds for add, delete and move targets, and for remote targets.
- **Counting:** it matches core. Both use `split('/').length > LIMITS.pathParts`, and the hook counts the normalised repository path that would be sent. Paths with `./`, `..`, `//` or an absolute prefix count correctly.
- **Outside the repository:** a deep path there is not counted. It is reported as `outsideRepo: true` with no path, as before.
- **Mixed patch:** the whole call is denied and nothing is sent. This is right for both clients, because a hook can only allow or deny a whole call.
- **Message:** "Path N exceeds the limit of 64 parts. Shorten that path or retry the other files separately." It names the limit and never repeats the path.

## Breaks

Each was made alone in a scratch copy, and both test files were run. There were no timeouts.

| Break in `packages/adapter-shared/src/hook.ts` | Codex test     | Claude Code test                   |
| ---------------------------------------------- | -------------- | ---------------------------------- |
| check removed                                  | caught         | caught                             |
| limit + 1 (`shared.depth`)                     | caught         | caught                             |
| `>=` instead of `>` (`shared.boundary`)        | caught         | caught                             |
| deep path left out, rest sent                  | caught         | caught                             |
| deep path silently allowed                     | caught         | caught                             |
| only the first path checked                    | caught         | not caught (its test has one path) |
| wrong path number in the message               | caught         | not caught                         |
| message repeats the path                       | **not caught** | **not caught**                     |
| reads skip the check                           | **not caught** | **not caught**                     |

After a merge with `main`, each new mutant matches exactly one place and is counted once.

## Blockers

None.

## Non-blocking findings

1. **The path number can be wrong** (`packages/adapter-shared/src/hook.ts:585`). It counts positions after outside paths and duplicates were removed.
   - A patch with `../o/x` first and a 65-part path second says "Path 1", which is the outside file.
   - A patch that updates `a`, moves it to `a`, then adds a 65-part path says "Path 2" for the third entry.
   - The call is still refused safely, but the hint can send the agent to the wrong file. The PR's claim that the path is identified by position holds only without such entries.
2. **No test stops the message from repeating the path.** An assertion that the reason does not contain the path would cover it.
3. **No test covers a deep read, delete target or move target.** They work today, as probed.
4. **Behaviour during an outage changed, and the PR doesn't say so.** With a registered session and the room failing, a 65-part write under `open`, and a 65-part read under `open` or `open-reads`, used to go ahead. They are now denied. This is the safe direction. When Claude Code has no connection settings, the fail mode still decides without a depth check (`packages/adapter-claude-code/src/hook.ts`, `handle`).
5. **Passing `depthMutants` through `packages/adapter-claude-code/mutants.ts` is no longer needed** since #75. It is harmless, but it conflicts with PR #70 in that file.
6. **No KC-2xx id was picked**, although the issue asks for one and the work rules expect it in the branch and commit names.

## Scope and hard constraints

The issue's request is done: a check before sending, a refusal that names the limit, and 64/65 cases for both clients. The cases are inline tests, not fixture files. Nothing is outside the issue. The change adds no model request, credential access, dependency or network use.

## Verdict

**passed**

---

## Merge with main

- **Merge commit:** 51dc79f7524dc27b4eeabd621da12149e56237e5, a merge of 3d8ae33 with main at 613b393, made by the Clients lead.
- **Checked by:** the Room lead.
- **Conflicts:** both hand-resolved conflicts keep both sides. The one exception is the import and spread of `depthMutants` in `packages/adapter-claude-code/mutants.ts`, which aren't needed since #75 finds `packages/adapter-shared/mutants.ts` by itself.
- **Unchanged from the verified head:** `hook.ts`, the Codex test and the two mutants are as checked at 3d8ae33.
- **Results on the merged tree:** typecheck passes and all 103 adapter tests pass. Each of the 162 mutants' search texts occurs once.
- **Mutant runs on this head:** CI shows them.
