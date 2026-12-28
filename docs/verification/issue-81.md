# Verification record: issues #81 and #88 (PR #92)

## Head SHA

`f8b384ae6dc7a88e414865d1d29e904dbdf796cb`, one commit on merge base `30907b0`. Detached worktree, clean before and after. The verifier did not write this code.

## Checks

`T` = `node --disable-warning=ExperimentalWarning --import ./scripts/test-setup/no-network.mjs --test --test-concurrency=3`

| Check                      | Result  | Command                                                                                       | Reason                                                              |
| -------------------------- | ------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| typecheck                  | passed  | `npm run --silent typecheck`                                                                  | exit 0                                                              |
| lint and format            | passed  | `npx biome check .`                                                                           | 416 files, 1 info in a file this PR does not touch                  |
| no-credentials             | passed  | `scripts/kc verify --only no-credentials`                                                     | 426 files scanned                                                   |
| no-model-calls             | passed  | `scripts/kc verify --only no-model-calls`                                                     | 426 files scanned                                                   |
| cli, adapter and mcp tests | passed  | `T packages/cli/test/*.test.ts packages/adapter-*/test/*.test.ts packages/mcp/test/*.test.ts` | 318 tests: 317 passed, 0 failed, 1 skipped (non-UTF-8 tracked name) |
| full verify                | not_run | `scripts/kc verify`                                                                           | machine overloaded, left to CI                                      |
| mutant runner              | not_run | `scripts/kc mutants`                                                                          | same; mutants applied by hand below                                 |
| CI                         | not_run | `gh pr checks 92`                                                                             | "no checks reported"; see B1                                        |

## Breaks

Each was applied in the verification worktree, tested and restored.

| Break                                        | Result                |
| -------------------------------------------- | --------------------- |
| `cli.session.plugin-marker`                  | killed, framework     |
| `cli.session.codex-next`                     | killed, framework     |
| `cli.id.path`                                | killed, client        |
| `cli.id.header`                              | killed, client        |
| `claude.root-write`                          | killed, gates         |
| `codex.root-write`                           | killed, Codex hooks   |
| `cli.session.marker-value` (changed search)  | killed, framework     |
| Own 1: ignore empty markers                  | killed                |
| Own 2: drop `PLUGIN_DATA`                    | killed                |
| Own 3: drop `CLAUDE_PLUGIN_DATA`             | killed                |
| Own 4: plugin markers beat Claude Code's     | killed                |
| Own 5: `agentShell` exits 0                  | killed                |
| Own 6: root write silently allowed           | killed, both adapters |
| Own 7: root reads refused too                | killed                |
| Own 8: writes outside the repository refused | killed                |
| Own 9: unnamed executes refused              | killed                |
| Own 10: `Koala-Subagent` not checked         | killed                |
| Own 11: root check moved after registration  | **survived**, see N1  |

## What was probed

- **Agent or person:** all 511 combinations of the nine markers, each with 11 values (empty, `0`, `false`, newline, over-long, token-shaped), gave no `person`. No variables, editor variables, `CODEX_HOME` and `CLAUDE_CONFIG_DIR` still give a person.
- **Approvals and handoffs:** these commands are only on `main`, so they were tested in a scratch merge with `3a5f131`. `approve`, `deny` and `handoff send --confirm` were refused in all 108 single-marker cases. With no marker, `approve` worked. In that merge, 149 of 149 selected cli and adapter tests passed.
- **Ids:** malformed and token-shaped path and session ids were refused with no request sent. The PR's test covers the other two id headers. A token-shaped value never appeared in client errors or in `init`, `join` and `doctor` output.
- **Root writes, Claude Code:** absolute, trailing slashes, `.`, `./`, `src/..`, `../repo`, links to the root, other case and an empty path were all denied without asking the room. Root reads and ordinary files are still asked about.
- **Root writes, Codex:** Update, Add, Delete and Move were denied for the root spellings tried, and so was a remote target. Deleting a link to the root names the link itself, which is correct.
- **Unreachable room:** with a registered Codex session, a root write was denied in `open`, `closed` and `open-reads` rooms.
- **Messages:** the new ones are plain and hold no path or token.
- **Brief §2:** no breach found.

## Blockers

- **B1. The branch conflicts with `main`, so CI has never run on this head.** GitHub reports `CONFLICTING` and zero checks. Full verify and the mutant runner therefore have no passing result anywhere; the PR text itself records the runner as failed at its baseline.
  Reproduce: `git merge-tree --write-tree --name-only f8b384a 3a5f131` reports a conflict in `packages/cli/mutants.ts`. It is only the task-id line in the header comment (line 2).

## Non-blocking notes

- **N1.** `packages/adapter-shared/src/hook.ts:594`: no test pins that a root write is refused when the room is unreachable and fails open. The behaviour is right today, but own break 11 survives. Issue #88 asks for a test that it "doesn't fail open".
- **N2.** With an unreachable fail-open room, a Codex root patch from a sub-agent not yet registered is allowed, because `packages/adapter-codex/src/index.ts` returns before `gate`. Any other write is allowed there too, so this follows the room's mode.
- **N3.** `packages/adapter-shared/src/classify.ts:266`: a patch naming the root and a file is sent with only the file. A patch naming the root and an outside path is sent as outside only. This is older than the PR.
- **N4.** `packages/cli/src/session.ts:27`: `PLUGIN_ROOT` and `PLUGIN_DATA` are generic names. A person who exports one is refused, and the advice to use another terminal may not help. This errs on the safe side; naming the variable would help.
- **N5.** `CLAUDE_PLUGIN_OPTION_<KEY>`, `CLAUDE_PROJECT_DIR` or `CLAUDE_ENV_FILE` alone still counts as a person. The platform notes say Claude Code hooks also get recognised markers, so no real case is known.

## Verdict

**failed**, for B1 only. No defect was found in the code. The merge makes a new head SHA, which needs its CI result and a short check of the merge.

---

## Merges with main

Checked by the Room lead.

### e3eeb8ea98538d3a2cb4c4bc0bebfa47f23c5a0d

Passed.

- The merge differs from an automatic one only in the `packages/cli/mutants.ts` header.
- New outage tests in both adapters cover the main session, a new session id and a sub-agent.
- Both `shared.root-after-register` mutants were killed by hand.
- Typecheck and lint pass. 341 client tests pass, 0 fail, 1 is skipped. 244 unique mutants. CI 18 of 18.

### c38558c55844e9259e0503993d4963c04435ecf9

Passed, at main 994be69.

- Against an automatic merge, only two header comments differ.
- Typecheck and lint pass. 345 client tests pass, 0 fail, 1 is skipped. 254 unique mutants.
