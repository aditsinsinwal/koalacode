# Codex adapter

Hooks and MCP config that connect Codex to a room.

**Owned by the Clients lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:clients`.

## Installing

In a project that has joined a room, run `koala connect codex` in your own terminal. It merges
[`templates/hooks.json`](templates/hooks.json) into `<project>/.codex/hooks.json` and
[`templates/config.toml`](templates/config.toml) into `<project>/.codex/config.toml`, after showing
what it will write and asking. It keeps everything already in those files, and leaves a file it
cannot merge with certainty for you, with the lines to add. The templates name only commands on
`PATH`, `koalacode-codex-hook` and `koalacode-mcp`, so what it adds holds no token and no path
of your computer. Your own settings in those files may, so check them before you commit them. Then
review the hooks in Codex's `/hooks`. The
[Codex quick start](../../docs/quickstart-codex.md#set-up-codex-for-this-project) has the steps,
and the steps by hand.

`koala connect codex` reads these templates, so a change to them changes what it writes. Keep the
server table `[mcp_servers.koalacode]` and one hook group per event: it refuses other shapes.

## Changing the hooks

`koalacode-codex-hook` runs `bin/koalacode-codex-hook.mjs`, one JavaScript file generated from
`src/main.ts` and every module it imports, so that Node starts faster (issue #63). The TypeScript is
the source of truth: never edit the generated file. After changing any module a hook uses, run
`npm run build:hooks -w @koalacode/adapter-shared` and commit the result. A test in
`packages/adapter-shared/test/bundle.test.ts` fails while the file is stale.
