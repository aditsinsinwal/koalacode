## Verification record: #119 (issue #106) at ea71be0

**Verdict: changes requested.** The check catches every embedded token, but it also refuses good invites. Head verified: `ea71be07a9adf63a6317a10da0fec78fd9f29fc4`. The verifier did not write this code.

### Blocker

**B1. About 1 in 6,850 valid invites is refused.** `packages/cli/src/init.ts:91` matches `kc_` and one more character anywhere in the code. An invite is `inv_` and 32 random bytes in base64url, an alphabet that holds `k`, `c` and `_`, so `kc_` turns up by chance. Of 2,000,000 codes made the way the server makes them, `inviteLink` refused 292. Such a code looks like `inv_upDDGT8Y…Hkc_0IZe8bm72aETA`.

What a person gets: `koala init` stops with "The server returned an invalid invite" after the room exists, and `koala revoke` says the link could not be issued and to check the server, after the old token is gone. Before this change neither could happen by chance.

**Suggested fix:** ask for as many characters as a real token has. `packages/core/src/redact.ts:56` uses `kc_[\w-]{32,}`, and the server makes `kc_` and 43 characters. An invite has 43 characters after `inv_`, so at `{32,}` a match by chance needs `kc_` within its first 9 characters, about 1 in 29,000. At `{43,}` it can't happen, because `kc_` and 43 more don't fit. So use 43 for an embedded token, and keep `isToken` for a code that is a token as a whole, of any length. Add a test with a valid invite that has `kc_` in the middle, and a mutant that shortens the length.

### Checks

| Check                    | Result  | Command                                          | Reason                                                                                              |
| ------------------------ | ------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Tokens in other places   | passed  | `inviteLink` called directly with made-up tokens | refused bare, after letters, digits, `-`, `_`, `.`, `~` and `inv_`, before `.y`, and split by a `.` |
| Valid invites            | failed  | the same, with 2,000,000 random invites          | 292 refused, see B1                                                                                 |
| Both commands            | passed  | read `init.ts` and `revoke.ts`                   | both use `inviteLink`, and both have a test with an embedded token                                  |
| Typecheck, lint          | passed  | `npm run typecheck`, `npx biome ci .`            | exit 0, one known info                                                                              |
| CLI tests                | passed  | `node --test` on `packages/cli`                  | 189 passed, 1 skipped, 0 failed                                                                     |
| Invite mutants           | passed  | `scripts/kc mutants --only cli.revoke.invite`    | 5 killed, 0 survived, both changed ones included                                                    |
| Full `scripts/kc verify` | not_run |                                                  | CI runs it                                                                                          |

### Note

With 43, a token that is cut short inside a longer code would pass. That is not a usable token.

---

# Verification record: issue #106 (PR #119)

**Verdict: passed** at `11afb6c60f2a157fac91995388d36fc735965876`, which contains main `541399d`.

Checked by the Room lead, who did not write it. The check at `ea71be0` had one blocker. This one read the whole change against main and used the results of GitHub Actions on this exact head.

## Checks

| Check                                                     | Result             | Command or reason                                                                                                                                                              |
| --------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| all 18 jobs of CI, on Ubuntu and macOS                    | passed             | GitHub Actions, run 52384447791                                                                                                                                                |
| all mutants, those for this change included               | passed             | the same run, Ubuntu: killed=515 survived=0 timeout=0 error=0                                                                                                                  |
| the length fits the server's codes                        | passed, by reading | `packages/server/src/access.ts` makes 32 random bytes, 43 characters. `kc_` and 43 more don't fit into the 43 characters after `inv_`, so a valid invite can't match by chance |
| random invites sent through `inviteLink`, as at `ea71be0` | not_run            | no local runs at the moment                                                                                                                                                    |

## Blocker, fixed

- About 1 in 6,850 valid invites was refused, because `kc_` and one more character anywhere in the code counted as a token. An embedded match now needs 43 characters after `kc_`. A code that is a token as a whole is still refused at any length. Tests cover a valid invite with `kc_` in the middle, and 42, 43 and 44 characters.

## Note

- A token cut short to 42 characters or fewer inside a longer code passes. It is not a usable token.
