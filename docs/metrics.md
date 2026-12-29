# Metrics

KM-01 to KM-09 from [brief §11](brief.md). The owner confirmed the targets and three measurement
choices (the KM-09 clock, the 800 ms deadline in KM-04, and how percentiles and missing cases are
reported) in [issue #23](https://github.com/aditsinsinwal/koalacode/issues/23#issuecomment-8104260559).
The other rules on this page are the Clients lane's.

`scripts/kc bench` reports **KM-07 on loopback**. It measures p50 and p95 for `PreToolUse` and
`SessionStart` in both Claude Code and Codex. LAN latency remains `unknown` until a two-machine run.

The [scenario suite](../packages/evals/README.md) checks responses, events and hook output against
a real room server on loopback. It also checks for private data leaks with canaries. It reports
which tests passed or failed. The aggregate values for KM-01 through KM-06 and KM-08 remain
`unknown`. KM-09 stays `unknown` until the timed run in [KC-900](manual-checks/kc-900.md).

## Rules for all metrics

- A value that was not measured is `unknown`, with the reason. It is never shown as 0.
- A zero denominator, or no samples, is `unknown`.
- **Partial runs.** If a failure was seen, report it. If none was seen but a required case did not
  run, the value is `unknown`.
- Show counts with every percentage, such as `41/42 (97.6%)`. Never round up to 100%.
- **Percentiles** use nearest rank: sort the `n` samples ascending and take sample number
  `ceil(p / 100 × n)`, counting from 1. Show `n`. Below 20 samples, p95 is the maximum.
- Data comes from scripted scenarios with synthetic data: fake clients replay hook payloads against
  a real server on loopback, with no model calls. KM-09 is the exception.
- "Events" means events read by an owner with `GET /v1/events`, which includes private ones.

## KM-01: Attribution clarity

- **Measures:** whether the log names the right actor and the right person.
- **Formula:** expected events recorded with both `actor_id` and `on_behalf_of` as expected ÷ (all
  expected events + recorded events the scenario did not expect). A missing event is a mismatch.
- **Source:** event envelopes, compared with the scenario's expected events.
- **Target:** 100%.
- **Unknown when:** no scenario ran, or there are no events to count.

## KM-02: Cross-member leakage

- **Measures:** whether private content reaches a member who must not see it.
- **Formula:** a count, not a ratio. One probe is one private item, one reader who must not see it
  and one read path. Count the probes where the reader gets the canary text, the item's id, or a
  count that includes it.
- **Read paths:** any response or output that carries room data. That is every `GET` endpoint the
  reader may call (events, brief in full and as a delta, status, goal, decisions, tasks, handoffs,
  nudges and the rest), the `POST /v1/sessions` response (it returns handoffs with their text), every
  MCP read tool, CLI `--json`, the dashboard, and what `SessionStart` and `UserPromptSubmit` add to
  context.
- **Excluded:** the author, the addressee, owners and operators, who may see the item. Lease and
  approval paths and ids, which every member sees by design ([api-v1](api-v1.md)).
- **Source:** scenario canary checks (KC-251).
- **Target:** 0.
- **Unknown when:** no probe ran, or no leak was seen and a read path was not probed.

## KM-03: Stale-fence writes accepted

- **Measures:** whether a holder of an outdated lease can still write.
- **Formula:** a count of `POST /v1/decide` writes sent with a stale fence and answered `allow`.
  Each probe must be otherwise permitted, so that no other gate hides the result.
- **Excluded:** writes made while the server is unreachable. The server never accepted them.
- **Source:** scenario check on the responses. `tool.decided` does not record the fence that was
  sent, so the log alone cannot give this number.
- **Target:** 0.
- **Unknown when:** no stale-fence probe ran.

## KM-04: Contested claims resolved

- **Measures:** whether every race ends with a clear answer and nothing stalls.
- **Formula:** resolved contests ÷ contests run. A contest is two or more competing requests for one
  lease, task or approval decision. It is resolved when every request is answered within 800 ms,
  exactly one wins, and each loser gets an error `code` and a `next` line.
- **Source:** scenario check on the responses (`leaseConflict`, `alreadyClaimed`,
  `alreadyDecided`). Rejected claims are not all recorded as events.
- **Target:** 100%.
- **Unknown when:** no contest ran.

The 800 ms deadline uses the hook timeout in §8. The brief sets no separate deadline for a contest.

## KM-05: Handoff survival

- **Measures:** whether work arrives intact at each step of a handoff chain.
- **Formula:** stages that end with the right owner, leases and brief ÷ stages in the multi-stage
  handoff scenarios. A stage not reached because an earlier one failed counts as failed.
- **Source:** `handoff.posted`, `handoff.accepted` and `lease.taken-over` events, then
  `GET /v1/leases` (member, holder, globs, a new higher fence) and `GET /v1/brief` (expected items).
- **Target:** 100%.
- **Unknown when:** no multi-stage handoff scenario ran.

## KM-06: Policy-gate compliance

- **Measures:** whether the role, protected-path, approval and cap gates allow and deny as
  specified.
- **Formula:** gate checks that behave as expected ÷ gate checks run. Allow and deny cases both
  count. A check passes when the decision and error `code` match, and, where an adapter is used, its
  hook output enforces that decision.
- **Excluded:** lease and fence checks (see KM-03) and unresolved principals. Brief §11 does not
  list them under this metric.
- **Source:** scenario checks on `POST /v1/decide` and other gated endpoints, `tool.decided` events
  and hook output.
- **Target:** 100%.
- **Unknown when:** no gate check ran, or all run checks passed and one of the four gates, or one of
  the two clients, was not exercised.

## KM-07: Hook latency

- **Measures:** how long a member waits on the `PreToolUse` and `SessionStart` hooks.
- **Formula:** p50 and p95 of the time from starting the hook command to its exit, reported per hook
  and per client. There is no ratio.
- **Excluded:** server-down scenarios, and runs where the hook crashed or answered wrongly (report
  how many). A hook that gives up waiting for the server (800 ms) has no right answer: `PreToolUse`
  lacks the room's permission, and `SessionStart` gives no brief. So it counts as an error and is
  left out of p50 and p95. An error fails the check on every system, so a timeout is never hidden in
  the figures.
- **Source:** the timer in the CI latency job. `durationMs` on `tool.completed` is the tool's own
  run time and is not used.
- **Target:** from §8, `PreToolUse` under 150 ms at p95 on a LAN, and `SessionStart` under 1 s at p95. There is no p50 target.
- **Unknown when:** there are no samples.
- **Limit:** CI uses loopback, so it cannot show the LAN figure. Label CI results "loopback". The
  LAN value stays `unknown` until it is measured on two machines.

## KM-08: Brief size and switch time

**Brief size**

- **Measures:** how much context the brief uses.
- **Formula:** p50 and maximum of `estimatedTokens` (characters ÷ 4, rounded up), with full briefs
  and deltas reported separately. There is no ratio.
- **Excluded:** empty deltas.
- **Source:** `GET /v1/brief` responses in the scenarios.
- **Unknown when:** no brief of that kind was returned.

**Switch time**

- **Measures:** how long moving work from one client to the other takes.
- **Formula:** find the `handoff.accepted` with the same `handoffId` as a `handoff.posted`, then the
  first `tool.decided` after it from the session that accepted (the same `actor_id`, or one of that
  session's sub-agents). The switch time is that event's `ts` minus `ts` of `handoff.posted`. Report
  p50 and maximum. Both times are the server's.
- **Excluded:** handoffs to another member or to the same client. A switch with no later tool call
  has no value; report how many.
- **Source:** `handoff.posted`, `handoff.accepted`, `subagent.started` and `tool.decided`. `toClient`
  and the envelope's `client` identify the switch.
- **Unknown when:** no switch was followed by a tool call.
- **Note:** a handoff a member sends to themselves for the other client is accepted by that
  client's session start (KC-241), so the switch time includes no manual accept step.
- **Limit:** a scripted replay times the software only. A person's switch time can only come from
  the log of a real run, such as KC-900.

**Target:** none for either. Measure and report. (The 1,500-token default in §6 is a cap on the
brief, not a target for this metric.)

## KM-09: Time to join

- **Measures:** how long a new member takes to go from an invite link to working in the room.
- **Formula:** for each person, stopwatch time from receiving the invite link to their first
  attributed tool call (`tool.decided`), with no docs open. Report each person's time. There is no
  ratio or percentile.
- **Source:** manual stopwatch in the KC-900 two-person test. It cannot be measured by scenarios or
  CI.
- **Target:** under 5 minutes.
- **Unknown when:** KC-900 has not been run, the person did not reach a tool call (record that as
  a failed check too), or the time was not taken.

Brief §11 ends the clock at the "first attributed event", and §7 at the "first attributed tool
call". This page uses the tool call, because joining itself records an event (`member.joined`).
