# Verification record: Issue #61 (PR #67)

## Head

`b6255878bb1b772bd57d91dc8fb32032c93ac7be`, one commit on top of current `main`. The tree was clean before and after the checks. The verifier did not write the code.

## Checks

CI is run 52211482200 (workflow `ci`, event `pull_request`, this head SHA, conclusion success).

| Check                                                           | Result  | Command                                                                                                    | Reason                                                                                              |
| --------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| lint                                                            | passed  | CI; also `npx biome check .`                                                                               | 390 files, no errors, 1 info in lines this PR doesn't touch                                         |
| typecheck                                                       | passed  | CI; also `npm run --silent typecheck`                                                                      | exit code 0                                                                                         |
| unit (full)                                                     | passed  | CI only                                                                                                    | ubuntu and macos                                                                                    |
| Claude Code gate tests                                          | passed  | `node --import ./scripts/test-setup/no-network.mjs --test packages/adapter-claude-code/test/gates.test.ts` | 4 of 4                                                                                              |
| Claude Code hook tests                                          | passed  | same command, `packages/adapter-claude-code/test/hooks.test.ts`                                            | 46 of 46                                                                                            |
| Codex hook tests                                                | passed  | same command, `packages/adapter-codex/test/hooks.test.ts`                                                  | 25 of 25                                                                                            |
| MCP server tests                                                | passed  | same command, `packages/mcp/test/server.test.ts`                                                           | 61 of 61                                                                                            |
| no-credentials, no-model-calls, workflow-rules, adapter-fixture | passed  | CI only                                                                                                    | ubuntu and macos                                                                                    |
| mutants (full)                                                  | passed  | CI only                                                                                                    | the ubuntu log says killed=163 survived=0 timeout=0 error=0                                         |
| scenario                                                        | not_run | CI job is green                                                                                            | the PR says no package defines `test:scenarios`, so the green job is not evidence; job log not read |
| latency                                                         | not_run | `scripts/kc bench`                                                                                         | the PR lists it as not run; not run here either                                                     |
| full `scripts/kc verify`                                        | not_run | not run locally                                                                                            | the machine is overloaded; CI results used instead                                                  |

## Breaks

Each break was made alone, in a scratch copy. "Old pattern" means putting back the looser check that the PR replaced. Every search text was found in exactly one place.

| Break                                                         | Caught | By                                                                |
| ------------------------------------------------------------- | ------ | ----------------------------------------------------------------- |
| `claude.id` mutant in `adapter-shared/src/hook.ts`            | yes    | "replace a tool id that core would redact before asking the room" |
| Old pattern in `adapter-shared/src/hook.ts`                   | yes    | same test                                                         |
| Old pattern in `adapter-shared/src/hook.ts`, Codex tests only | **no** | all 25 Codex tests still pass                                     |
| `mcp.session` mutant                                          | yes    | "ids changed by redaction never reach the room"                   |
| Old pattern for the MCP session id                            | yes    | same test                                                         |
| `mcp.subagent` mutant                                         | yes    | same test                                                         |
| Old pattern for the MCP sub-agent id                          | yes    | same test                                                         |
| `mcp.argument` mutant                                         | yes    | same test                                                         |
| Old pattern for MCP id arguments                              | yes    | same test                                                         |

CI also lists all four new mutants as killed.

## Behaviour with a secret-shaped id

The id was `kc_` followed by 43 characters. For Claude Code, the stub room refused any request carrying it, as core's own validators do. The Codex tests use an in-memory room that does not validate ids, so the Codex rows show only what the hook itself does.

| Client and field                               | `main`                 | This PR                                                |
| ---------------------------------------------- | ---------------------- | ------------------------------------------------------ |
| Claude Code `tool_use_id`, `prompt_id`         | sent, then denied      | replaced or left out, call goes ahead (correct)        |
| Claude Code `session_id`, `agent_id`, edit     | sent, then denied      | not sent, blocked (correct)                            |
| Claude Code `session_id`, `agent_id`, **read** | sent, then denied      | not sent, **allowed with no request to the room** (B2) |
| Codex `tool_use_id`, `turn_id`, PreToolUse     | sent to the room       | not sent, **blocked, exit code 2** (B1)                |
| Codex `tool_use_id`, `turn_id`, PostToolUse    | event sent with the id | **event dropped** (B1)                                 |
| Codex `session_id`, `agent_id`, PreToolUse     | sent to the room       | not sent, blocked (correct)                            |

In all these cases the refused id is no longer sent, and no hook output repeated it.

## Blockers

- **B1. Codex still blocks a tool call because of a bookkeeping id.** `packages/adapter-codex/src/index.ts:44` and `:52`.
  - `validate` throws when `isId` refuses `turn_id` or `tool_use_id`. It runs before the shared fallback to `randomId` (`packages/adapter-shared/src/hook.ts:311`) and before the unknown correlation id (`:163`), so Codex never reaches either.
  - Failing case: the `PreToolUse/bash` fixture with `tool_use_id` or `turn_id` set to `kc_` plus 43 characters gives exit code 2, "could not check this tool call, so it was blocked", and no request.
  - Issue #61 asks for a fallback instead of blocking. The PR text says "The shared hook serves both clients", which is not true for this fallback, and no Codex test covers it.
- **B2. A Claude Code read that was denied is now silently allowed.** `packages/adapter-shared/src/hook.ts:94-95`, with `packages/adapter-claude-code/src/hook.ts:94-95`.
  - `parse` now throws for a secret-shaped `session_id` or `agent_id`, and `crashed` lets every read through.
  - Failing case: the `PreToolUse/read` fixture with such a `session_id` or `agent_id` gives exit code 0, no decision and no request. On `main` the room's refusal gave `deny`.
  - No test covers this. No known client uses ids of this shape, so the practical risk is low, but it loosens a gate.

## Non-blocking findings

- **N1.** `packages/cli/src/session.ts:30` keeps its own id pattern. `detectSession` accepts a secret-shaped `CLAUDE_CODE_SESSION_ID`, which can then be sent as `Koala-Session`. The issue doesn't name this file, so a follow-up is enough.
- **N2.** `packages/cli/src/client/index.ts:62`, `:130` and `:149`: the shared HTTP client still checks ids with `ID_PATTERN` only. The PR states this limit. Using `parseId` here would cover every caller, including the CLI.
- **N3.** `packages/mcp/src/tools.ts:112`: an unknown argument name is repeated in the error, even when it looks like a secret. Core hides such a name (`packages/core/src/validate.ts:187`). This was there before, and it is a field name, not an id value.
- **N4.** `packages/adapter-claude-code/mutants.ts:26` carries the MCP mutants, because the runner in `scripts/kit/mutants.ts` imports only fixed lists. It works, but the MCP list belongs in the runner, which is a Room file.
- **N5.** The MCP test covers one id argument (`assigneeId`). Id lists such as `leaseIds` use the same check but have no test of their own.
- **N6.** The branch and commit use "Issue #61" instead of a `KC-nnn` id.

## Scope and hard constraints

- Seven files changed, all in Clients packages. Nothing outside the issue.
- No new dependency, lockfile change, model SDK, model host or credential access.
- `ID_PATTERN` stays in `packages/mcp/src/tools.ts` only for the advertised JSON schemas.
- The ids that the MCP server takes from its input are all checked with `parseId` before any request.

## Verdict

**failed** (B1, B2)

---

# Verification record: Issue #61 (PR #67), re-check

## Head

`091d6f5136b0e945382e36d0b76b052b0a8eb7ee`. The tree was clean before and after the checks. The verifier did not write the code. The earlier record covered `b625587`.

## Commits since the earlier record

| Commit    | Content                                    | Result                                                             |
| --------- | ------------------------------------------ | ------------------------------------------------------------------ |
| `743802f` | merge of `main` at `dc6c4fd` (KC-129, #75) | `git show --remerge-diff` is empty, so nothing was changed by hand |
| `091d6f5` | the fixes for B1 and B2                    | read in full; nothing outside the issue                            |

The branch is up to date with `main`. The whole PR changes 12 files, all in the Clients lane. It has no change to `core`, `server`, `scripts/`, dependencies or the lockfile, and adds no model SDK, model host or credential access.

## Checks

CI is run 52218544267 (workflow `ci`, event `pull_request`, this head SHA, conclusion success).

| Check                                                           | Result  | Command                                                                                                    | Reason                                                                                              |
| --------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| lint                                                            | passed  | CI; also `npx biome check .`                                                                               | exit code 0; 392 files, 1 info, no errors                                                           |
| typecheck                                                       | passed  | CI; also `npm run --silent typecheck`                                                                      | exit code 0                                                                                         |
| unit (full)                                                     | passed  | CI only                                                                                                    | ubuntu and macos                                                                                    |
| Claude Code gate tests                                          | passed  | `node --import ./scripts/test-setup/no-network.mjs --test packages/adapter-claude-code/test/gates.test.ts` | 8 of 8                                                                                              |
| Claude Code hook tests                                          | passed  | same command, `packages/adapter-claude-code/test/hooks.test.ts`                                            | 46 of 46                                                                                            |
| Claude Code plugin tests                                        | passed  | same command, `packages/adapter-claude-code/test/plugin.test.ts`                                           | 13 of 13                                                                                            |
| Codex hook tests                                                | passed  | same command, `packages/adapter-codex/test/hooks.test.ts`                                                  | 27 of 27                                                                                            |
| MCP server tests                                                | passed  | same command, `packages/mcp/test/server.test.ts`                                                           | 61 of 61                                                                                            |
| Mutant runner tests                                             | passed  | same command, `scripts/kit/mutants.test.ts`                                                                | 20 of 20                                                                                            |
| no-credentials, no-model-calls, workflow-rules, adapter-fixture | passed  | CI only                                                                                                    | ubuntu and macos                                                                                    |
| mutants (full)                                                  | passed  | CI only                                                                                                    | both systems: killed=165 survived=0 timeout=0 error=0                                               |
| scenario                                                        | not_run | CI job is green                                                                                            | the PR says no package defines `test:scenarios`, so the green job is not evidence; job log not read |
| latency                                                         | not_run | `scripts/kc bench`                                                                                         | the PR lists it as not run; not run here either                                                     |
| full `scripts/kc verify`                                        | not_run | not run locally                                                                                            | the machine is overloaded; CI results used instead                                                  |

## Earlier blockers

Same probes as before, with the id `kc_` followed by 43 characters. In every case the id was not sent and no hook output repeated it.

| Client and field                                      | Result at this head                               |
| ----------------------------------------------------- | ------------------------------------------------- |
| **B1** Codex `tool_use_id`, `turn_id`, PreToolUse     | **fixed**: exit code 0, `POST /v1/decide` is sent |
| **B1** Codex `tool_use_id`, `turn_id`, PostToolUse    | **fixed**: the event is sent                      |
| **B2** Claude Code `session_id`, `agent_id`, read     | **fixed**: exit code 2, no request                |
| Claude Code `session_id`, `agent_id`, edit            | exit code 2, no request                           |
| Claude Code `tool_use_id`, `prompt_id`, read and edit | goes ahead after asking the room                  |
| Codex `session_id`, `agent_id`, PreToolUse            | exit code 2, no request                           |

## Malformed ids

Compared with `main`, using `../x`:

| Case                                                                       | `main`                 | This PR                                                            |
| -------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------ |
| Claude Code `session_id`, `agent_id`, read                                 | goes ahead, no request | same                                                               |
| Claude Code `session_id`, `agent_id`, edit                                 | blocked                | same                                                               |
| Claude Code `session_id`, `agent_id`, PostToolUse                          | silent, no request     | same                                                               |
| Codex `session_id`, `agent_id`                                             | blocked                | same                                                               |
| Codex `turn_id`, `tool_use_id` missing or empty, or `tool_use_id` a number | blocked                | same                                                               |
| Codex `turn_id`, `tool_use_id` as `../x`                                   | blocked                | **changed**: not sent, replaced or left out, and the room is asked |

The last row follows from the requested fix. The room still decides on the call.

## Breaks

Each break was made alone, in a scratch copy. Every search text was found in exactly one place, and every break was caught.

| Break                                                 | Caught by                                               |
| ----------------------------------------------------- | ------------------------------------------------------- |
| `claude.read` mutant                                  | "block a read with a redacted session_id…"              |
| Read block removed                                    | the read tests for `session_id` and `agent_id`          |
| Read block without `session_id`                       | the read test for `session_id`                          |
| Read block without `agent_id`                         | the read test for `agent_id`                            |
| Read block widened to every refused id                | "a handler error blocks anything but a read"            |
| `claude.id` mutant                                    | five gate tests                                         |
| Old pattern in the shared hook, Claude Code tests     | five gate tests                                         |
| Old pattern in the shared hook, Codex tests           | both new Codex tests (this break was not caught before) |
| `codex.fallback` mutant                               | "replace a refused tool_use_id…"                        |
| Codex `turn_id` check made strict again               | "replace a refused turn_id…"                            |
| Codex `tool_use_id` check removed                     | "malformed gates block…"                                |
| Codex `turn_id` check removed                         | "malformed gates block…"                                |
| `mcp.session`, `mcp.subagent`, `mcp.argument` mutants | "ids changed by redaction never reach the room"         |

CI lists all six new mutants as killed on both systems.

## Documentation

`docs/platform/codex.md:28-31` now describes the required fields, the replacement tool id and the omitted turn id. It matches the code, except for N2.

## Blockers

None.

## Non-blocking findings

- **N1.** The PR description is stale. It has the results table from the earlier head, lists four of the six new mutants, and doesn't mention the Codex fallback or the read block.
- **N2.** `docs/platform/codex.md:30` says events report `unknown` when core refuses a turn id. That is true for tool and prompt events. `turn.ended` and `subagent.ended` are not sent at all, because `stops` in `packages/adapter-codex/src/index.ts` needs a usable turn id. On `main` they were sent with the refused id, which core's validators reject, so this is not a regression. No gate is affected.
- **N3.** `packages/adapter-codex/mutants.ts` has no header comment, unlike the other mutant lists.
- **N4.** There is no mutant for the Codex `turn_id` fallback. A test does cover it, as shown above.
- **N5.** Still open from the earlier record, and fine as follow-ups:
  - `packages/cli/src/session.ts:30` keeps its own id pattern.
  - The shared HTTP client in `packages/cli/src/client/index.ts` checks ids by syntax only.
  - `packages/mcp/src/tools.ts` repeats an unknown argument name in its error.
  - Id lists such as `leaseIds` have no test of their own.
- **N6.** The branch and commit subjects don't use a `KC-nnn` id.

The earlier finding about MCP mutants being listed through the Claude Code package is resolved: the runner now finds each package's list itself.

## Verdict

**passed**
