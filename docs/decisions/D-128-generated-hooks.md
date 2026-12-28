# D-128: The hooks start from generated JavaScript

- **Status:** approved by the owner on 2026-12-28
- **Task:** KC-148, for KC-225 (#98) and issue #63

## Context

`AGENTS.md` says that Node runs our TypeScript directly. A hook starts for every tool call, so its start-up time is felt each time. Node has to find,
read and strip about 50 modules for it. In the measurements of #98, one JavaScript file with all of them takes about 75 ms less.

## Decision

1. **The two hook entry points start from one generated JavaScript file each.** Everything else still runs as TypeScript.
2. **The TypeScript is the source of truth.** Nobody edits a generated file, and it says so in its first lines.
3. **Whoever changes code that the hooks use builds the files again,** in the same pull request: `npm run build:hooks -w @koalacode/adapter-shared`. That includes
   changes in `packages/core` and `packages/cli`, so a pull request of either lane may contain the rebuilt files.
4. **A test fails when a generated file doesn't match its sources,** and says how to build it.
5. **When a generated file conflicts in a merge,** settle the sources and build it again. Never merge it by hand.
6. **No new dependency.** The build uses what Node 22 has.

## Known limits

- Two pull requests that both change code used by the hooks conflict in the generated files, so the second needs a new build.
- A reviewer can't read a generated file usefully. The test in point 4 stands in for that.
