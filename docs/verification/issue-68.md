# Verification record: issue #68 (PR #93)

## Head SHA

`234814d6c42a6fb4ed4f575f0ae6b9f1d8ac2382`, tree clean before and after. Verifier did not write this code.

`T` = `node --disable-warning=ExperimentalWarning --import ./scripts/test-setup/no-network.mjs --test`

## Checks

| Check                      | Result  | Command                                   | Reason                                                                           |
| -------------------------- | ------- | ----------------------------------------- | -------------------------------------------------------------------------------- |
| typecheck                  | passed  | `npm run --silent typecheck`              | exit 0                                                                           |
| lint                       | passed  | `npx biome check .`                       | 1 info, in a file this PR does not touch                                         |
| no-credentials             | passed  | `scripts/kc verify --only no-credentials` | 434 files scanned                                                                |
| no-model-calls             | passed  | `scripts/kc verify --only no-model-calls` | 434 files scanned                                                                |
| cli, adapter, mcp tests    | passed  | `T --test-concurrency=3 <files>`          | 326 passed, 0 failed, 1 skipped                                                  |
| join tests, 5 times        | passed  | `T packages/cli/test/join.test.ts`        | 14 of 14 each time, load average 11 to 16. See note 1                            |
| new mutant                 | passed  | by hand, see breaks                       | killed                                                                           |
| default deadline unchanged | passed  | own script, silent stub, no `timeoutMs`   | exit 3, reason `timeout`, after 10.1 s and 10.2 s                                |
| not settable by a person   | passed  | own script and reading                    | see below                                                                        |
| full verify, mutant runner | not_run | `scripts/kc verify`, `scripts/kc mutants` | machine overloaded. CI: all 18 jobs pass on macOS and Ubuntu (`gh pr checks 93`) |

**Who can set it.** `packages/cli/src/main.ts` builds `Io` without `timeoutMs`, and nothing reads it from the environment or a flag. `--timeoutMs` and `--timeout-ms` are refused with exit 2. Setting `TIMEOUT_MS`, `timeoutMs` and `KOALA_TIMEOUT_MS` in the environment left the deadline at 10 s. Only `join` uses the new field.

## Breaks

| Break                                    | Result       | Test that failed                                 |
| ---------------------------------------- | ------------ | ------------------------------------------------ |
| mutant `cli.join.timeout`                | killed       | "gives up when the room does not answer in time" |
| `Io.timeoutMs` not passed to the command | killed       | same                                             |
| timeout reported as `no-connection`      | killed       | same                                             |
| room denials reported as unreachable     | killed       | "reports a used invite"                          |
| invite code not hidden in errors         | killed       | "reports a used invite"                          |
| product default 10 s becomes 1 ms        | **survived** | none in `join.test.ts`                           |
| stub ignores `keepAlive: false`          | **survived** | none in `join.test.ts`                           |

The used-invite test still fails when its behaviour is broken, so the longer deadline does not hide a real fault.

## Does it address the cause?

It removes both suspected causes from the suite, but neither is proven to be the one in #68. The PR says this openly.

- **Client deadline.** The issue suspects this one. The suite now waits 60 s for a stub that answers at once.
- **Reused connection.** With the server in a separate process, blocking the client for 6 s made the next `fetch` fail with `no-connection`, which `join` reports as exit 3. With client and stub in one process, as in this suite, blocks of 4 to 7 s did not reproduce it.

`koala join` sends one request per process, so the reused-connection case does not affect real use of `join`.

## Blockers

None.

## Non-blocking notes

1. Five earlier join runs each failed one test. They are discarded: the verifier's own break script was editing the same worktree at the time. The five runs in the table were made afterwards on a confirmed clean tree.
2. `packages/cli/src/join.ts:27`: every join test now sets the deadline, so nothing in that suite notices a wrong product default. A small check of the 10 s value would close this.
3. The new test relies on a 50 ms deadline against a 3 s answer. A long enough stall of the process could still matter in theory; it was not seen.
4. It merges cleanly with `main` as fetched. It conflicts with #90 in `packages/cli/mutants.ts`, so whichever merges second needs `origin/main` merged in and a new check.

## Verdict

**passed**

---

## Merge with main

Checked by the Room lead at 5ce2dc3fac94c557538849eaf22dcf72baffd370: passed.

- The only hand change is in `packages/cli/test/stub-server.ts`, where both sides are kept whole.
- Otherwise the PR's own changes are the same lines as before.
- Typecheck and lint pass. 339 client tests pass, 0 fail, 1 is skipped. 247 unique mutants.

## Merge with main after #92

Checked by the Room lead at 7534e6a198ea1a9c5a9e89ed97f8be0638cca40e: passed.

- It holds current main (ff76d2f), and both mutant lists are whole.
- Apart from that, the PR's own changes are the same lines as before.
- Typecheck and lint pass. 346 client tests pass, 0 fail, 1 is skipped. 271 unique mutants.

## Merge with main after #101

Checked by the Room lead at 8835667cf72a3483f47d34889efc1a3f248de81a: passed.

- A clean merge of main at ec93430. The PR's own changes are the same before and after.
- Typecheck, lint, no-credentials and no-model-calls pass. 350 client tests pass, 0 fail, 1 is
  skipped. 275 unique mutants.
