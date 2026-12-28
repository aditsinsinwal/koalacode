# D-120: One pure rule for a tool call, and tighter limits on globs

- **Status:** Decided, 2026-12-27, by the Room lead (KC-127).

## Context

The checks of #52 and #55 left points open in #54. The order of the checks on a tool call is in the server, where only tests over
HTTP reach it. A write that lists no paths needs no lease. KC-115 measured 145 ms for a claim for each member who holds as many globs as
D-113 allows, and the server answers nobody else in that time.

## Decision

1. **Core decides a tool call.** One pure function takes the member, the settings, the leases, the approvals and what is counted. It returns
   the answer, the approvals to use up, and whether the call counts. The server reads, calls it once, and writes what it says.
   The order and the results stay as in D-108 and D-112.
2. **What a call may need an approval for, and which approvals it can see, are in core too**, because asking for an approval works out
   the same thing from the recorded call (D-113 point 4).
3. **A write with an empty list of paths needs `outsideRepo: true`.** Otherwise it is `invalidInput` for `paths`, `not-allowed`, like
   a write whose paths are `null`.
4. **The globs of one claim have at most 2,048 characters together, and those of a member's leases 8,192.** Both are half of what D-113 says.
   The time grows with the product of the two, so each member costs between a quarter and a third of before. 50 globs of 40 characters still fit.
5. **The room has no limit of its own.** Two or three greedy members could use it up, and nobody else could claim anything.
6. **One function says whether an address is this computer**, for the server, the checks and `--host`. It understands every way of writing it.

## Considered

- Hiding the empty list in the adapters: another client could still leave the paths out.
- A lower limit on the number of globs: the cost depends on their length as well.
