# D-107: What the brief shows, and what it drops

- **Status:** Decided, 2026-12-26, by the Room lead (KC-106, KC-117).

## Context

Brief §6 fixes the order of the sections, the budget, and that the goal and your own leases are never
dropped. It leaves the format, the drop order between sections and the content of a delta open. #6 item 6
asked which nudges a delta shows, and what marks them read.

## Decision

1. **A delta never contains nudges.** Clients get new ones from `GET /v1/nudges?unread=true` and then mark
   them read. In a delta they would arrive twice. The full brief shows unread nudges and does not mark
   them read, so a session that ends at once loses none.
2. **Over the budget, the activity digest goes first**, then the oldest item of any section, one at a time.
   The goal, your role and your own leases always stay, even when they alone are over the budget. In a delta,
   so do the results of your own approval requests: `room_status` lists only pending ones, and the next delta
   doesn't repeat them. Another member's ended lease can go: it is missing from `room_status`, which says that
   it ended.
3. **A section says how many items it left out and where to see them.** Agents have no tool that lists
   decisions, so for those it names the dashboard.
4. **Everything a member wrote as text is on lines that start with ` |`.** An item's first line starts with
   `- ` and holds ids, names, times and states, each cleaned to one short line. So a member can't write a line
   that ends the block or looks like koalacode's own text. Control, bidirectional, zero-width and other
   invisible characters are removed, and each item has a length limit.
5. **A decision that a newer one replaces is left out.** In a delta, the newer one names it, because the reader
   may have seen it. It names only the one it replaces directly: if d_3 replaces d_2 and d_2 replaced d_1, the
   delta names d_2, which the reader may never have seen. The full brief names none.
6. **A delta shows the present state of what changed**, once per item, and leaves out changes the reading session
   made itself. What its sub-agents did is shown, because the main session may not know. Renewed leases are
   not news.
   **An item's age in a delta is the time of its last change**, counting only the changes that make it show up.
   So the newest change comes first in a section, and over the budget what changed longest ago goes first. The
   full brief goes by when an item was made, and for tasks by when they were last updated.
7. **The text holds no current time.** The same room state always gives the same text, which keeps the start
   of a session's context stable.

## Considered

- Dropping whole sections, lowest priority first: brief §6 says oldest first.
- Adding nudge ids to the brief so that one request is enough: it saves a request per prompt. It can still be
  added later without breaking a client.
