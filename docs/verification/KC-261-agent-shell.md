# Verification record: PR #101, the agentShell sentence

## Head SHA

`0cb233c68ae5c3be4de0cd35ac10bcb69de79815`, which holds `main` at `ce637a4`. The checker did not write it. The whole difference was read: `docs/troubleshooting.md` and one line of `packages/cli/test/troubleshooting.test.ts`.

## Checks

| Check                                | Result          | Command                                                     | Reason                                                                                                                                                                            |
| ------------------------------------ | --------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| text against the source              | passed          | `git grep` in `packages/cli/src/errors.ts` and `session.ts` | Both sentences are word for word. `agentShell` is given for Codex variables, or plugin variables alone. `sessionUnusable` is only for a Claude Code session id that can't be used |
| the failure is gone                  | passed          | `troubleshooting.test.ts`, before on `main` and now         | failed on `ce637a4`, passes here                                                                                                                                                  |
| typecheck                            | passed          | `npm run --silent typecheck`                                | exit 0                                                                                                                                                                            |
| lint, no-credentials, no-model-calls | passed          | `scripts/kc verify --only <check>`                          |                                                                                                                                                                                   |
| all package tests                    | passed          | `node --test` with `no-network.mjs`                         | 1,880 pass, 0 fail, 1 skipped                                                                                                                                                     |
| full verify, full mutants            | not_run         | `scripts/kc verify`, `scripts/kc mutants`                   | left to CI                                                                                                                                                                        |
| CI                                   | not_run in part | `gh pr checks 101`                                          | 16 pass, 2 pending when read                                                                                                                                                      |

## Blockers

None.

## Verdict

**passed**, once CI is green.
