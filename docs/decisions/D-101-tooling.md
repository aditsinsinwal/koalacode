# D-101: Workspace tooling

- **Status:** Decided, by the Room lead, 2026-12-25 (KC-001).

## Context

Brief §12 asks for strict TypeScript on Node 22, few dependencies pinned exactly, a lockfile, and one
formatter and one linter.

## Decision

- **npm workspaces.** npm ships with Node, so contributors install nothing else.
- **Node runs the TypeScript directly**, by stripping types. There is no build step for tests or
  scripts. This needs Node 22.18 or later, erasable syntax only, and `.ts` in import paths.
  `tsconfig.base.json` enforces the syntax. Published packages will still need a build to JavaScript,
  because Node does not strip types inside `node_modules`.
- **`node:test`** as the test runner.
- **Biome** as both formatter and linter.

Three development dependencies: `typescript`, `@biomejs/biome` and `@types/node`. No runtime
dependency.

## Considered

- pnpm: stricter about undeclared dependencies, but one more tool to install.
- Vitest, ESLint and Prettier: more features, and many more transitive dependencies.
