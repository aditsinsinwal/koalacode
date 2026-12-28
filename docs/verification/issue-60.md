## Verification record: issue #60 (PR #72)

- Head: `4b0f6b5a5e6884c5e64216db05c171bace507e21` (branch `codex/issue-60-codex-room`), merge base `f1d0823a986c7a78b9d20b34c837ae4981cf8574`
- Checked by: Clients lead verifier
- Result: **failed**
- Read: AGENTS.md, issue #60, the PR body, `git diff origin/main...HEAD`, `adapter-shared/src/room.ts`, `adapter-codex/src/tools.ts`, the Claude Code `main.ts` for comparison.

### Checks

As the coordinator directed, the full `scripts/kc verify` was not run locally. The table comes from CI run 52212346141 on the head (https://github.com/aditsinsinwal/koalacode/actions/runs/52212346141). Locally (macOS, Node 22, scratch copy with its own `npm ci`) I ran only the PR's target tests and the gate breaks.

| Check           | Result  | Command                                                                           | Reason                                                                                                      |
| --------------- | ------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| lint            | passed  | `npm run --silent lint`                                                           | CI ubuntu and macos passed                                                                                  |
| typecheck       | passed  | `npm run --silent typecheck`                                                      | CI ubuntu and macos passed                                                                                  |
| unit            | failed  | `npm test --silent`                                                               | CI macos-latest failed (B1). ubuntu passed                                                                  |
| no-credentials  | passed  | `scripts/kc verify --only no-credentials`                                         | CI both passed                                                                                              |
| no-model-calls  | passed  | `scripts/kc verify --only no-model-calls`                                         | CI both passed                                                                                              |
| workflow-rules  | passed  | `scripts/kc verify --only workflow-rules`                                         | CI both passed                                                                                              |
| adapter-fixture | failed  | `npm run test:fixtures -w packages/adapter-claude-code -w packages/adapter-codex` | CI macos-latest failed (B1), and it failed locally on macOS too. ubuntu passed                              |
| scenario        | not_run | `npm run test:scenarios`                                                          | no package defines a `test:scenarios` script yet                                                            |
| mutants         | failed  | `scripts/kc mutants`                                                              | CI macos-latest: "baseline failed: npm test --silent" (B1). ubuntu: killed=164 survived=0 timeout=0 error=0 |
| latency         | not_run | `scripts/kc bench`                                                                | there is no server to measure yet (KC-115)                                                                  |

**Mutants.** The new `codex.room`, `codex.state`, `codex.remote`, `codex.deadline` and `codex.git` are spread into `claudeCodeMutants`, which `scripts/kit/mutants.ts` loads, so they do run. All five were killed in CI ubuntu. I also applied each by hand locally, after the B1 test fix, and each was killed by `adapter-codex/test/hooks.test.ts`.

### Requirements (issue #60 and the coordinator's list)

| Requirement                                       | Code                                                                                                 | Test / evidence                                                                                   |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Room from the tool's file paths (findRoom/locate) | `runHook` passes `locate` → `findRoom(..., toolPaths)`. `apply_patch` paths come from `describeTool` | "patch paths locate their own room before cwd, including a move destination" (fails on macOS, B1) |
| Lookup budget (2 s shared)                        | `lookup.ts` `roomLookup`, `timeoutMs` getter                                                         | "git and keychain lookups share two seconds…". `codex.deadline` killed                            |
| `fittingBrief`                                    | `sessionStart` and `userPrompt` now always use `fittingBrief`                                        | The prompt delta is pinned (`budget: 1000`). **SessionStart is not** (B3)                         |
| No data folder created                            | `isAbsolute(stateDir)` check. `notConnected` returns before `open()`                                 | Probe: a missing absolute stateDir outside a room is not created. **No test pins it** (B4)        |
| Paths outside the repo                            | lookup falls back to cwd                                                                             | Probe: `/nonexistent…/f` → `/` is looked up (notConnected), then cwd                              |
| Repo root as target                               | `existingFolder` / `findRoot`                                                                        | Probe: `Update File: <A>` → room A, decision paths `[]`                                           |
| Symlinks                                          | `real(resolve(at), true)`                                                                            | Probe: a path through a link to A → room A, path `deep/x`. Break killed by 4 tests                |
| Deep paths                                        | `existingFolder` walks up                                                                            | Probe: a 10-level missing path in A → room A. Break killed                                        |
| Multiple targets in different rooms               | first target with a room wins                                                                        | **B2**: the other room's write is not gated                                                       |
| Remote targets                                    | `if (remote) return []`                                                                              | Covered by the move test. `codex.remote` killed                                                   |
| Must not touch hook start-up                      | `main.ts` changes only `connect: roomLookup()` (issue item 1)                                        | No stdin, transport or bootstrap change. It does not overlap #65's `hook.ts` hunks                |

### Gate breaks (scratch copy; adapter-claude-code, adapter-codex, evals tests; baseline with the B1 realpath fix applied)

| Break                                                                        | Result             |
| ---------------------------------------------------------------------------- | ------------------ |
| `codex.room` (ignore patch targets)                                          | killed             |
| `codex.state` (skip the stateDir check)                                      | killed             |
| `codex.remote` (resolve remote paths locally)                                | killed             |
| `codex.deadline` (restart the 2 s budget on every lookup)                    | killed             |
| `codex.git` (treat git failure inside a repo as notConnected)                | killed             |
| Reverse target order / last target only / first target only                  | killed (move test) |
| Drop cwd from the folders tried                                              | killed (61)        |
| Do not resolve relative paths against cwd                                    | killed (12)        |
| Do not follow symlinks                                                       | killed (4)         |
| Skip `existingFolder`                                                        | killed (1)         |
| A `notConnected` lookup no longer skipped past                               | killed (3)         |
| Codex prompt delta asks for the whole brief                                  | killed (1)         |
| **Codex SessionStart asks for the whole brief (`GET /v1/brief`, no budget)** | **survived** (B3)  |
| **Codex `runHook` creates the data folder at start, room or not**            | **survived** (B4)  |

### Blockers

- **B1. The new test fails on macOS, so CI is red.** On the head, CI macos-latest fails `unit`, `adapter-fixture` and `mutants` (baseline). Repro on macOS: `node --test packages/adapter-codex/test/hooks.test.ts` gives `not ok … patch paths locate their own room before cwd, including a move destination`. `findRoom` returns realpaths (`/private/var/folders/…/other`), but the test compares them with the unresolved `mkdtemp` paths (`/var/folders/…`), and the fake `connect` matches `root === s.cwd` on the unresolved path. Fix: in `setup`, use `realpathSync(mkdtempSync(join(tmpdir(), 'kc221-')))` (or compare realpaths). With that one-line change all 28 Codex tests pass locally.
- **B2. A patch touching two rooms is checked only by the first room.** Repro: repos A and B both have a room, and cwd is a third folder with no room. Run Codex `PreToolUse` `apply_patch` with `*** Add File: <A>/x` and `*** Add File: <B>/y`. Only A is looked up, and the decision sent to A has `paths: ["x"]`. `<B>/y` is placed outside A's root, so it is dropped, and the call is allowed. B's room never sees the write: no lease check, no event. Swap the order and B is asked and A's write is ungated. Fix: look up every target's root. When targets fall in more than one repository with a room (or a lookup that is not `notConnected`), deny with a next step ("split the patch per repository"), or gate in each room. Add a test with targets in two rooms.
- **B3. Nothing pins Codex SessionStart using `fittingBrief`** (issue item 4). Changing `sessionStart` back to `run.me().call('GET /v1/brief')` for Codex passes every adapter and evals test. Fix: in "session, brief delta, …", assert that the first `GET /v1/brief` query carries the budget (`{ budget: 10000 }` or whatever `CONTEXT_CHARS` sends).
- **B4. Nothing pins "no data folder is created"** (issue item 5). Adding `mkdirSync(deps.stateDir, { recursive: true })` at the top of Codex `runHook` passes every test, because every test's stateDir already exists. Fix: add a test that runs a hook outside any room with an absolute, non-existent stateDir and asserts it still does not exist. If that matches Claude Code, also cover a gated call in a room.

### Non-blocking notes

- **N1. A patch that cannot be parsed loses the payload's cwd.** `payloadOf` catches what `describeTool` throws (a malformed patch, or more than 200 paths) and returns `{}`, so `findRoom` falls back to `process.cwd()`. Codex runs hooks in the session folder, so this is usually the same folder and then fails closed (`BLOCKED`). Catching the `pathsFor` error separately and keeping `cwd` would remove the dependency on `process.cwd()`.
- **N2. Only `apply_patch` gives Codex paths.** For other Codex tools `toolPaths` uses `toolPath`, which knows only Claude Code tool names. A shell `rm` of a file in room A, with cwd outside any room, is looked up only by cwd and is not gated (probe). The issue gives `apply_patch` only as an example, so this is a follow-up.
- **N3. Parts of issue #60 left out.** Item 3 (a `CLAUDE_PROJECT_DIR` equivalent) is not done, which the PR states under Limits. Item 5's `crashed` wrapper and stdin deadline from Claude Code's `main.ts` are not ported. That fits "do not touch hook start-up", but it should be noted on the issue.
- **N4. Where the Codex mutants are listed.** They are reached through `adapter-claude-code/mutants.ts` (`...codexMutants`) rather than their own catalogue entry. That works today. Once KC-129 (#75) discovers catalogues per package, it should not run them twice.

---

# Verification record: Issue #60 (PR #72), re-check

- **Head:** 47a00f49b6534ddb3c2d4ca8dcce89babd4ab0aa. The fixes are 0c63969 and 47a00f4; 0cab6e4 is a merge of main (#75).
- **Verifier:** the Clients lead. This is not the author.
- **Result:** passed. B1 to B4 from the failed check at 4b0f6b5 are fixed.

## Blockers from 4b0f6b5

| Blocker              | Fix                                                                                                                                                                                         | Evidence                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| B1, macOS paths      | `setup` wraps the temp folder in `realpathSync`                                                                                                                                             | CI passes on macOS and Ubuntu                                                                      |
| B2, mixed-room patch | `findRoom` reports the patch targets' roots. If they span more than one git repository, a `PreToolUse` is denied with "Split the patch into one patch per repository." and no room is asked | new tests for two rooms (both orders), one room, and one room plus a target outside any repository |
| B3, brief budget     | the first `GET /v1/brief` from `SessionStart` must ask `{ budget: 2000 }`                                                                                                                   | mutant `codex.brief` is killed                                                                     |
| B4, data folder      | a missing absolute data folder stays absent outside a room                                                                                                                                  | mutant `codex.folder` is killed                                                                    |

## Checks

| Check                            | Result                       | Command                                                                                              |
| -------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------- |
| CI on 47a00f4                    | passed, 18 of 18             | PR checks                                                                                            |
| Codex hook tests                 | passed, 31 of 31             | `node --import ./scripts/test-setup/no-network.mjs --test packages/adapter-codex/test/hooks.test.ts` |
| Codex mutants                    | passed: killed=8, survived=0 | `scripts/kc mutants --only codex.`                                                                   |
| full `scripts/kc verify` locally | not_run                      | the machine is overloaded; CI is the full-suite result                                               |

## Gate breaks (my own, each run against the hook tests)

| Break                                                                                                   | Result          |
| ------------------------------------------------------------------------------------------------------- | --------------- |
| also count cwd and project folder as targets (`resolved` in place of `resolved.slice(0, paths.length)`) | caught, 1 fails |
| count every target folder, git repository or not                                                        | caught, 1 fails |
| deny mixed patches only on `PostToolUse`                                                                | caught, 2 fail  |
| deny only when there are 3 or more repositories                                                         | caught, 2 fail  |

## Notes (not blocking)

- **N1.** A target counts toward "mixed" only when its root holds `.git`. A connected room folder that is not a git repository would not count. Rooms are made from repositories, so this matches how rooms are found today.

---

## Merge with main

- **Merge commit:** 4fa69f06161feb390af4f164b254359be1651881, a merge of 47a00f4 with main at 0caea6e, made by the Clients lead.
- **Checked by:** the Room lead.
- **Conflicts:** the one hand-resolved conflict, in `packages/adapter-codex/mutants.ts`, keeps both lists. Every other file has exactly the change from 47a00f4.
- **Results on the merged tree:** typecheck passes, and 301 of 301 adapter, MCP and cli tests pass. All 191 mutants have a unique id and a search text that occurs once.
- **Mutant runs on this head:** CI shows them.

## Merge with main

- **Merge commit:** bceb03527350a7aeaa92b18f5471051d12828380, a merge of ffe089f with main at 3a5f131 (after #71), made by the Clients lead.
- **Checked by:** the Room lead, with `git show --remerge-diff`.
- **Hand changes:** only in `packages/adapter-codex/test/hooks.test.ts`, which keeps both sides' tests. No line of either side is lost or added.
- **Results on the merged tree:** typecheck and lint pass. 334 cli, adapter and MCP tests pass and 1 is skipped. All 236 mutants have unique ids and search texts that each occur once. `scripts/kc mutants --only codex.` killed 9 of 9.
