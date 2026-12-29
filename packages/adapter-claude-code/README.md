# Claude Code adapter

The plugin that connects Claude Code to a room: hooks that check each tool call with the room, and
the `koala` MCP server with the room's tools.

**Owned by the Clients lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:clients`.

## Install from a clone

You need Node 22.18 or later as `node` on your PATH, git, and Claude Code 2.1.295 or later. Older
versions ignore `onFailure`, so a crashed or hung hook lets the call through.

1. In the koalacode clone, run `npm ci`.
2. In the repository you work in, start Claude Code with
   `claude --plugin-dir <clone>/packages/adapter-claude-code/plugin`.

Run `koala join` in that repository first, in your own terminal. It saves the room's address and
your token, which the plugin reads. It doesn't install the plugin: that is step 2. In a repository
that hasn't joined a room, the plugin loads and stays silent.

The plugin runs from the clone, which must stay where it is. Do not copy the `plugin` folder or
install it through a marketplace: it uses code outside that folder, and Node does not run `.ts` files
under `node_modules`.

## Changing the hooks

The hooks run `plugin/hooks/koala-hook.mjs`, one JavaScript file generated from `src/main.ts` and
every module it imports, so that Node starts faster (issue #63). The TypeScript is the source of
truth: never edit the generated file. After changing any module a hook uses, run
`npm run build:hooks -w @koalacode/adapter-shared` and commit the result. A test in
`packages/adapter-shared/test/bundle.test.ts` fails while the file is stale.

In a folder with no room the hooks do nothing. State is kept in the plugin's data folder.

## Known limits

- A command of more than 10,000 characters, or nested more than 100 levels deep, is not read. The
  room is asked to approve it, labelled `delete-files`.
- Each prompt asks the room for changes that fit, and the room leaves out the oldest. If they are
  still too long they are cut, and the next prompt goes on from there. The agent can read what was
  left out with `room_brief`.
- A session that used two rooms ends only in the last one. The other room's leases last until they
  expire.
- A call goes to the room of the file it names, else of the working folder, else of the folder the
  session started in. A command run outside any joined repository, in a session that also started
  outside one, is not checked, whatever files it touches.
- A hook gives the room 800 ms in all, and that includes the time git and the keychain take to
  find the room's token. A keychain slower than that makes the room count as unreachable, and its
  fail mode decides. Git and the keychain are stopped 2 seconds after the hook starts, however many
  folders are tried, so a hook ends well inside the 5 seconds Claude Code gives it.
- If koalacode's own config cannot be used (for example, when your home directory is itself a git
  repository), the hooks cannot tell whether a folder has a room. They then refuse changes.
- A broken install, such as a missing `npm ci`, makes Claude Code refuse changes in every folder
  while the plugin is loaded.
- Reading command text is not a security boundary.
