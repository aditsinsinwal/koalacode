# D-201: Scenario format and fake clients

- **Status:** Decided, by the Clients lead, 2026-12-26 (KC-203).

## Context

Brief §11 measures the product with scripted, model-free scenarios: fake clients replay recorded
hook payloads against a real server. Neither the server nor the adapters exist yet, so this decides
the format and how a scenario is run, with a skeleton in `packages/evals`.

## Options

- **Scenarios as TypeScript test files.** Full freedom to script and assert. Each file can also skip
  steps or weaken checks, and nothing tells us whether everything ran.
- **Scenarios as data, run by one runner.** Less freedom: each new kind of check is added to the
  format. Every scenario is judged the same way, and a step that did not run is always visible.
- **A fake client that calls core or the adapter's functions in-process.** Fast, but it skips the
  hook entry point, stdin, stdout and the exit code, which is where a hook can fail open.
- **A fake client that runs the adapter's hook entry point as a child process.** Slower. It tests
  what Claude Code or Codex would see.

## Decision

Scenarios are data (JSON), and the fake client runs the real entry point as a child process against a
real server on loopback. No model, and no real `claude` or `codex`.

### Format `koalacode-scenario-1`

The types are in `packages/evals/src/scenario.ts`, and `validate.ts` checks untrusted input: no
coercion, unknown fields refused.

- `room`: the settings and the members with their roles.
- `clients`: which member runs which agent (`claude-code` or `codex`), with which session id.
- `steps`, in order:
  - `hook`: a payload from a client;
  - `api`: a request to API v1, as an agent session or as a person;
  - `control`: `advance-time`, `stop-server` or `start-server`.

Each step lists every event it records, in order, with `kind`, `actor_id`, `on_behalf_of` and any
`data` fields to check. Hook and API steps also give the expected `allow` or `deny`, and may list
canaries in `absent`. A denied API step gives its code. A hook's denial carries only a sentence, so
its code is checked on the `tool.decided` event.

People are written `human:<member name>`, because the server picks member ids.

### Drivers and results

The runner takes a `ServerDriver` and a `ClientDriver` as parameters, so it can be tested with
in-memory fakes. The client driver replaces the payload's `cwd` and `transcript_path` with real
ones, gives each member a separate config directory, and enforces a timeout on the child process.

A scenario is `passed`, `failed`, `not_run` or `not_applicable`, with a reason. It is `passed` only
when every step ran and matched. The run stops at the first step that does not pass, and the steps
after it are `not_run`. A hook that crashes or times out is `failed`, even though Claude Code would
let the tool call through.

### Metrics

| Metric | From                                                                          |
| ------ | ----------------------------------------------------------------------------- |
| KM-01  | `actor_id` and `on_behalf_of` of the expected events                          |
| KM-02  | `absent` canaries on each read path                                           |
| KM-03  | a stale write after `advance-time`, expected `deny` with `staleFence`         |
| KM-04  | each contested claim expecting a decision, and a code when denied             |
| KM-05  | not fully covered yet: a stage's final leases and brief need response checks  |
| KM-06  | gate steps (role, protected path, approval, cap) with their expected decision |

The skeleton reports each scenario's result. It does not calculate the metrics yet.

## Needed from the Room lane

1. **Start a test server.** A supported way to start `koalacode-server` on a loopback port chosen by
   the system, with an empty temporary store, to read its `setupCode` without scraping terminal
   text, and to stop it. Room setup then uses `POST /v1/room`, invites and `POST /v1/join`.
2. **Control its clock.** Lease, approval and invite expiry use the server's clock, and API v1 has
   no way to move it. For example, an injectable clock in an in-process start function. It must not
   be reachable through the API of a normal server. Until then `advance-time` is `not_run`.
3. **Restart on the same store and port**, for `stop-server` and `start-server`.
4. **A fixed set of events per action.** Scenarios list events exactly, so we need to know which
   events each request records, including ones recorded lazily such as `lease.expired`, and whether
   a refused lease claim records any.

## Not in format 1

Added with the first scenario that needs them:

- using a value from an earlier response, such as an approval, lease or member id (needed for the
  approval round trip, handoffs and breaking a lease);
- checking fields of a response or of the brief (KM-05);
- steps that run at the same time. The lease race is decided by order, so it does not test two
  requests arriving together;
- timings for KM-07 and KM-08.

## Still open

- **Codex.** There are no Codex platform notes yet, so the runner cannot read a Codex hook result
  and reports such a step as `not_run`.
- **Claims by an agent.** An `api` step stands in for the MCP tool `claim_paths`. The adapter must
  learn of that lease from the server or from shared local state.
