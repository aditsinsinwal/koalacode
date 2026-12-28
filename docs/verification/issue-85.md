# Verification record: issue #85 (PR #90)

## Head SHA

`8756e4df12384aa778034f954fff387b712941be`, tree clean before and after. Verifier did not write this code.

`T` = `node --disable-warning=ExperimentalWarning --import ./scripts/test-setup/no-network.mjs --test`

## Checks

| Check                      | Result  | Command                                                       | Reason                                                                                 |
| -------------------------- | ------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| typecheck                  | passed  | `npm run --silent typecheck`                                  | exit 0                                                                                 |
| lint                       | passed  | `npx biome check .`                                           | 1 info, in a file this PR does not touch                                               |
| no-credentials             | passed  | `scripts/kc verify --only no-credentials`                     | 427 files scanned                                                                      |
| no-model-calls             | passed  | `scripts/kc verify --only no-model-calls`                     | 427 files scanned                                                                      |
| cli, adapter, mcp tests    | passed  | `T --test-concurrency=3 <files>`                              | Third run: 314 passed, 0 failed, 1 skipped, in 25 s. See note 1 for the first two runs |
| new mutants                | passed  | by hand, see breaks                                           | both killed                                                                            |
| proxy matrix               | passed  | own script, child processes                                   | see below                                                                              |
| comparison with `fetch`    | passed  | own script, 30 server behaviours plus address and token cases | 4 differences, note 3                                                                  |
| full verify, mutant runner | not_run | `scripts/kc verify`, `scripts/kc mutants`                     | machine overloaded. CI: all 18 jobs pass on macOS and Ubuntu (`gh pr checks 90`)       |

**Request paths.** No `fetch` call or global agent is left in `packages/*/src`. `join`, `init`, `doctor` and the MCP server use the default in `packages/cli/src/client/index.ts:128`. The hooks pass their own `createSend`.

**Proxy matrix.** http and https rooms, each with upper case variables, lower case variables, `--use-env-proxy`, `ALL_PROXY`, a non-matching `NO_PROXY`, a matching `NO_PROXY`, and a dead proxy. The new client reached the room and the proxy saw nothing in all 14 cases. As a control, `fetch` sent `CONNECT` to the live proxy in 8 of them.

**Redirects.** 301, 302, 303, 307 and 308 all fail as before. The redirect target got 0 requests.

**Same result as `fetch`:** early close, cut-off body, hanging server or body, non-JSON, empty answer, 101, 103, 204, 304, 500, oversized headers, refused connection, malformed token. The existing HTTPS tests cover an untrusted certificate, `NODE_EXTRA_CA_CERTS` and a wrong host name.

## Breaks

| Break                                    | Result       | Test that failed                                    |
| ---------------------------------------- | ------------ | --------------------------------------------------- |
| mutant `cli.client-fetch.cli`            | killed       | `proxy.test.ts`                                     |
| mutant `cli.client-fetch.mcp`            | killed       | mcp `main.test.ts`                                  |
| Node's default agent instead of our own  | killed       | `proxy.test.ts`, mcp `main.test.ts`, `http.test.ts` |
| redirect answers accepted                | killed       | `http.test.ts`                                      |
| no size limit                            | killed       | `http.test.ts`                                      |
| abort signal ignored                     | killed       | `http.test.ts`                                      |
| certificates not checked                 | killed       | `http.test.ts`                                      |
| `doctor` passes `fetch`                  | killed       | `proxy.test.ts`                                     |
| `init` sends before refusing the address | killed       | `init.test.ts`                                      |
| `init` passes `fetch`                    | **survived** | none in `proxy.test.ts` or `init.test.ts`           |

## Blockers

None in the code.

## Non-blocking notes

1. The first two suite runs failed 2 and 3 tests, with no failing test in common. Each took over 15 minutes; the log shows system sleep during the first. The first run's two files passed when rerun alone. The second run's failures were not rerun alone, but passed in the third full run.
2. The branch conflicts with `main` in `packages/cli/mutants.ts`. It needs `origin/main` merged in, and the new head needs a check. `main` has since gained `packages/cli/src/everyday.ts`, which calls `createClient` without `fetch`, so it should get this fix too. That was read, not run.
3. Differences from `fetch`:
   - An answer over 4 MiB is now `server-error`; it was accepted before.
   - A gzip answer nobody asked for is now `server-error`; it was decoded before.
   - 407, and 421 to a POST, are now `server-error`; they were `no-connection`.
4. `packages/cli/src/init.ts:226`: no test notices if `init` alone goes back to `fetch`. It sends the setup code and owner token, so a proxy test for it is worth adding.
5. After a 6 s blocked event loop, `fetch` failed with `no-connection` on a reused connection. The new client succeeded after 3, 6, 7 and 9 s.
6. Rooms reachable only through an environment proxy no longer work with the CLI or MCP server. The PR says so; the docs do not yet.

## Verdict

**passed** at this SHA. The merge conflict must be resolved before merging.

---

## Merge with main

Checked by the Room lead at 2356b2a4a8715e981a3a4f32b0ff7ced1703d803: passed.

- Against an automatic merge, only `packages/cli/mutants.ts` (the header line and three new mutants) and `packages/cli/test/proxy.test.ts` (two new tests) differ.
- Typecheck and lint pass. 338 client tests pass, 0 fail, 1 is skipped.
- All 246 mutants have unique ids, and each search text is found once.
- The five `cli.client-fetch` mutants were killed by hand.
- The new tests check that the proxy saw nothing, and that the room got the setup code and the owner token.
