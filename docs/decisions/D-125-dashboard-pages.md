# D-125: The dashboard's tasks, handoffs and activity

- **Status:** accepted by the Room lead, for review by the Clients lead (contract)
- **Task:** KC-137
- **Builds on:** [D-124](D-124-dashboard.md), whose points hold for these pages too

## Context

The brief (§7) wants the dashboard to show activity, tasks and handoffs. The API has lists of tasks and handoffs, newest first. `GET /v1/events` only
starts at the oldest event, so finding the newest ones means reading the whole log.

## Decision

1. **Three pages, only for reading:** `GET /dashboard/tasks`, `/dashboard/handoffs` and `/dashboard/activity`. They come after "Who holds what" and "Approvals" in
   the navigation. The owner's settings are KC-139.
2. **`GET /v1/events` gets `order`** (contract 1.4), `oldest` or `newest`. Without it, nothing changes: oldest first. `after` is the last event you have, in the order you
   ask for, and `more` says whether there are more in that direction. The channel filter is the same, and so is `notFound` for an event you can't see.
3. **A page passes its query to the API as it was sent, and adds its own `limit=50`, and `order=newest` for activity.** The API checks it, and refuses a field that comes
   twice. So a bad cursor, an unknown field, or another `limit` is a refusal page with the API's words, and a page has no rules of its own for this.
4. **Pages of a list.** Each shows at most 50 items. When there are more, a link "Older" goes on, and keeps the filter. There is no link back: the browser has one.
5. **Tasks** show the title, the text, the state, who has it, the paths and the branch. A task that nobody has says "Nobody". Links filter by state, with "All" first, and the one in
   use has `aria-current`.
6. **Handoffs** show from whom, to whom and for which client ("any agent" when it is open), the state, what is done, what remains, open questions, branch, commit and worktree. A private one says
   "Private", in words. Whether a member sees it is the API's decision.
7. **Activity** has one sentence for each event, with the time, the person and the agent. Every kind of event has its sentence, and a new kind doesn't compile without one.
   Sentences are made only from what the event holds: no text a member wrote, and an id only where nothing better is known. A private event says "Private".
8. **Someone who has left, or hasn't joined yet,** is "a member who is not active", because the API names only active ones. The page can't tell which it is.
9. **Text from members** keeps its line breaks. Paths, branches and worktrees show their invisible characters, as in D-124, point 10.
10. **Showing a page changes nothing.** Reading a handoff here doesn't accept it, and nothing counts as read.

## Known limits

- A page doesn't refresh itself. There is no JavaScript, and a page that reloads by itself is hard to use with a screen reader.
- For someone who sees little of a long log, the server reads far back to fill a page of activity.

## Considered

- **Reading the whole log for the page.** Rejected: it grows with every tool call.
- **A `before` field instead of `order`.** Rejected: the first page has no event to start before, so it would need a second field anyway.
- **Accepting a handoff from the dashboard.** Not now: these pages only read. Without a session, the claims would also stay pending until the
  person's next claim, so accepting from the agent that goes on with the work is better.
