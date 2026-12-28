# D-112: What the server records, and when

- **Status:** Decided, 2026-12-27, by the Room lead (KC-112).

## Context

Core decides each tool call, but it has no clock and no memory. The contract leaves open when leases and approvals
that ran out are ended, how a call is counted without reading the whole log, and what a repeated request records.

## Decision

1. **Whatever ran out ends first.** Every request that changes something first ends the expired leases and
   approvals, with a `lease.expired` or `approval.expired` event each, in the same transaction. A refused request
   undoes this too, and the next one does it again. A read never counts one that ran out.
2. **These events belong to the person whose lease or approval ended.** The actor is `system`, the
   client is `server`, and the correlation and model are unknown.
3. **Each answer of `POST /v1/decide` is recorded**, also a repeated one, because the second answer can differ.
   Only a request that the contract refuses as a whole, such as invalid input, is not.
4. **An unresolved session or sub-agent is a denial of `decide`** like any other, with HTTP 200. It is not recorded,
   because nobody knows who acted. Every other endpoint answers it as an error.
5. **A call is counted by member, `callId` and `callHash`**, in a table of its own. A client that reuses an id for another
   call is counted again. The table has the day the call was first asked. It holds no names and no paths.
6. **Approvals are used up in the transaction that allows the call.** `approval.used` comes before `tool.decided`, once
   per approval. Only the same call, with the same `callId` and `callHash`, may use one again. Otherwise a client could
   keep one id and write to a protected path as often as it likes.
7. **The events of a private session are private.** The session's channel decides, never the request. Lease and approval
   events stay visible to everyone (D-105).
8. **A batch of `POST /v1/events` is resolved one event at a time**, each with its own sub-agent, and is recorded whole or
   not at all. Its client is the session's. A `clientEventId` belongs to its session.
9. **A folder above a protected path is protected too**, like a folder above a lease (D-104). Deleting `docs` asks for
   the same approval as deleting `docs/secret/a.md`. It works for the leading parts of a glob without `*`. Approvals for protected
   paths are asked for writes and for commands whose paths are known, never for reads.
10. **A `causation_id` is kept only if the member can see that event** (stricter since [D-122](D-122-what-events-tell.md), 2)**.** Otherwise the answer would tell them that a
    hidden event exists.
11. **The number of calls shown in `GET /v1/status` comes from the same table** as the cap (KC-113).
12. **`subagent.ended` may name only a sub-agent of the session that reports it.**

## Considered

- A timer that ends leases: the server would write while nobody asks for anything, and tests would depend on time.
- Counting from the log: each call would read all earlier days, and pruning would change the count.
