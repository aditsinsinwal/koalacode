# Privacy

> **Status: skeleton (KC-001).** Nothing described here is built yet. This is the plan from
> [brief §10](brief.md). KC-140 replaces it with what was built, and each claim then names its test.
> Until then every test is `not_run`.

## Events

- **Stored:** ids, counts, timings, hashes, codes and file paths.
- **Never stored:** prompt text, tool input or output, file contents, secrets.
- **Where:** in the room server's database, on the machine of the member who runs it.
- **Test:** not_run

## Stored content

- **Stored:** only what members write to share: the goal, decisions, tasks, handoffs and nudges.
- **Test:** not_run

## Retention, set by the owner

- The room owner must choose how long events are kept, and separately how long content is kept. There
  is no preselected answer. Both can be changed later.
- Expired events are pruned daily. A signed checkpoint keeps the remaining log verifiable. The key that
  signs it stays in the room's database.
- Expired content is deleted daily by its own setting, open tasks and open handoffs included. Only the
  current goal always stays.
- **Test:** not_run

## Other commands

- `koala export` exports everything as JSON.
- `koala forget <member>` deletes a member's content, revokes their tokens and replaces their name
  with a tombstone.
- **Test:** not_run

## Telemetry

- None. Nothing leaves the machines in the room.
- **Test:** not_run
