# Evals

Scripted, model-free scenarios. Private: never published to npm.

**Owned by the Clients lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:clients`.

## Scenarios (KC-203)

The format is in [D-201](../../docs/decisions/D-201-scenario-format.md), with an example in
[scenarios/lease-race.json](scenarios/lease-race.json). The validator and runner are in `src/`.

## The scenario suite (KC-250)

`npm run test:scenarios` runs every file in `scenarios/`, one for each scenario in brief §11. Each
starts a room server in its own process on loopback, with its own store and clock, and sets the room
up with `koala init` and `koala join`. Then it drives the clients through their entry points:

- hooks run as child processes of the generated files that Claude Code and Codex start;
- `koala` runs in the test's process, in each member's own temporary home and repository;
- the MCP server runs as a child process, and gets one `tools/call` a step.

No model, `claude` or `codex` is involved. Each step checks the answer and the exact events the room
recorded. `KC_SCENARIO=<part of a file name>` runs fewer, and `KC_SCENARIO_DEBUG=1` shows each
answer and event when a step fails. `test/gates/` holds one scenario a file, for the mutants in
`mutants.ts`.

The suite added these to format 1. They are optional, so older scenarios stay valid.

- A `hook` step may name a `fixture`, such as `PreToolUse/edit.json`. Its fields go under the
  step's `payload`, and `/tmp/example/repo` and `synthetic-cwd` become the member's repository.
- A `cli` step runs `koala` as a `member`, with `args` and without `--json`, which the driver adds.
  An `mcp` step calls one `tool` with `args`, for a client's session.
- `api`, `cli` and `mcp` steps may `save` a value for later steps: a JSON pointer into the answer,
  or for `mcp` a regular expression with one group. `{{name}}` uses it in a later step, and
  `{{member:<name>}}` is a member's id.
- `expect.present` lists text the answer must hold, and `expect.body` maps JSON pointers to the
  values the answer must have there. `expect.absent` may name a saved value, such as an id.
- A member with `"joins": false` is invited but never joins, so the room has one active member less.
