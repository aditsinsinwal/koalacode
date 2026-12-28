# Codex adapter

Hooks and MCP config that connect Codex to a room.

**Owned by the Clients lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:clients`.

## Changing the hooks

`koalacode-codex-hook` runs `bin/koalacode-codex-hook.mjs`, one JavaScript file generated from
`src/main.ts` and every module it imports, so that Node starts faster (issue #63). The TypeScript is
the source of truth: never edit the generated file. After changing any module a hook uses, run
`npm run build:hooks -w @koalacode/adapter-shared` and commit the result. A test in
`packages/adapter-shared/test/bundle.test.ts` fails while the file is stale.
