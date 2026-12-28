/**
 * KC-110. KC-111. KC-112. KC-113. KC-119. KC-120. KC-125. The tables of the store and the rules the database itself enforces
 * (D-110 to D-113, D-115, D-116, D-121).
 *
 * Reads and writes: nothing. `store.ts` runs the SQL and registers `eventFits` as `event_fits`.
 *
 * A migration on `main` is never edited, because files made with it exist. Add a new one instead. The
 * lists of allowed values repeat core's, and a test compares them.
 */
import { type RoomEvent, verifyChain } from '@koalacode/core';

/**
 * Whether an event's text can follow the event with the hash `prev`. Its own hash has to be right, and
 * the text has to be what `JSON.stringify` writes. Otherwise it could name a key twice, and SQLite reads
 * the first one but JavaScript the last.
 */
export function eventFits(body: string, prev: string | null): 1 | 0 {
  try {
    const event = JSON.parse(body) as RoomEvent;
    return JSON.stringify(event) === body && verifyChain([event], prev).ok ? 1 : 0;
  } catch {
    return 0;
  }
}

const FIRST = `
create table room (
  only_row integer primary key check (only_row = 1),
  id text not null,
  settings text not null check (json_valid(settings))
) strict;

create table members (
  seq integer primary key, -- the order they were added in
  id text not null unique,
  name text not null unique,
  role text not null check (role in ('owner', 'operator', 'contributor', 'viewer')),
  state text not null check (state in ('invited', 'active', 'forgotten')),
  tool_calls_per_day integer,
  approvals_per_day integer,
  joined_at text
) strict;

create table sessions (
  id text primary key,
  client text not null check (client in ('claude-code', 'codex')),
  member_id text not null references members (id),
  ended integer not null check (ended in (0, 1))
) strict;

create table subagents (
  id text primary key,
  session_id text not null references sessions (id),
  parent_id text,
  unique (id, session_id),
  foreign key (parent_id, session_id) references subagents (id, session_id)
) strict;

-- The log. Only the text is stored. The other columns are read from it.
create table events (
  seq integer primary key autoincrement,
  body text not null,
  event_id text not null unique generated always as (body ->> '$.event_id') virtual,
  -- Null, and so refused, for anyone but a person.
  member_id text not null references members (id) generated always as (
    iif(body ->> '$.on_behalf_of' glob 'human:*', substr(body ->> '$.on_behalf_of', 7), null)
  ) virtual,
  client text not null generated always as (body ->> '$.client') virtual
    check (client in ('claude-code', 'codex', 'cli', 'dashboard', 'server')),
  channel text not null generated always as (body ->> '$.channel') virtual
    check (channel in ('shared', 'private')),
  ts text not null generated always as (body ->> '$.ts') virtual
    check (ts glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
  prev_hash text generated always as (body ->> '$.prev_hash') virtual,
  hash text not null generated always as (body ->> '$.hash') virtual
) strict;

-- One row: where the log ends, and the highest fence so far. Triggers keep it up to date.
create table head (
  events integer not null,
  last_hash text,
  last_ts text,
  last_fence integer not null
) strict;
insert into head values (0, null, null, 0);

create trigger head_insert before insert on head begin
  select raise(abort, 'head has one row');
end;

create trigger head_delete before delete on head begin
  select raise(abort, 'head has one row');
end;

-- Only a new last event moves the end of the log, by one. So this also checks the event's seq.
create trigger head_update_log before update of events, last_hash, last_ts on head
when new.events is not old.events + 1 or not exists (
  select 1 from events where seq = new.events and hash = new.last_hash and ts = new.last_ts
) begin
  select raise(abort, 'head follows the log');
end;

-- Every new fence is written here, so it is at least 1 and higher than all before it.
create trigger head_update_fence before update of last_fence on head
when new.last_fence <= old.last_fence begin
  select raise(abort, 'fences go up');
end;

-- INSERT OR REPLACE would remove an event with the same id without running events_delete.
create trigger events_insert before insert on events begin
  select raise(abort, 'event exists')
    where exists (select 1 from events where event_id = new.event_id);
  select raise(abort, 'event does not follow the last one')
    where not event_fits(new.body, (select last_hash from head));
  select raise(abort, 'event is older than the last one')
    where new.ts < (select last_ts from head);
end;

create trigger events_inserted after insert on events begin
  update head set events = events + 1, last_hash = new.hash, last_ts = new.ts;
end;

create trigger events_update before update on events begin
  select raise(abort, 'events never change');
end;

create trigger events_delete before delete on events begin
  select raise(abort, 'events are never deleted');
end;

create table leases (
  id text primary key,
  state text not null check (state in ('live', 'pending')),
  holder text not null,
  member_id text not null references members (id),
  reserved_for text references members (id),
  fence integer not null,
  task_id text,
  granted_at text not null,
  expires_at text not null,
  check ((state = 'pending') = (reserved_for is not null)),
  unique (id, state)
) strict;

create trigger leases_inserted after insert on leases begin
  update head set last_fence = new.fence;
end;

create trigger leases_updated after update of fence on leases when new.fence <> old.fence begin
  update head set last_fence = new.fence;
end;

-- The state is that of the lease, repeated here for the index below.
create table lease_globs (
  lease_id text not null,
  state text not null,
  position integer not null,
  glob text not null,
  glob_key text not null, -- the same for every spelling of a glob
  primary key (lease_id, glob_key),
  foreign key (lease_id, state) references leases (id, state) on update cascade on delete cascade
) strict;

create unique index lease_globs_live on lease_globs (glob_key) where state = 'live';
`;

/** The check on `hash` refuses a token or code in clear. */
const SECOND = `
create table tokens (
  hash text primary key check (length(hash) = 64 and hash not glob '*[^0-9a-f]*'),
  member_id text not null references members (id),
  created_at text not null,
  expires_at text,
  revoked_at text
) strict;

create table invites (
  hash text primary key check (length(hash) = 64 and hash not glob '*[^0-9a-f]*'),
  member_id text not null references members (id),
  created_at text not null,
  expires_at text not null,
  used_at text,
  revoked_at text
) strict;

-- Secrets of the room itself, in clear. Never show, log or record one.
create table keys (
  name text primary key,
  value text not null
) strict;
`;

const THIRD = `
alter table sessions add column channel text not null default 'shared'
  check (channel in ('shared', 'private'));

create table approvals (
  id text primary key,
  subject text not null check (json_valid(subject)),
  call_hash text,
  state text not null check (state in ('pending', 'approved', 'denied', 'expired', 'used')),
  requested_by text not null,
  on_behalf_of text not null,
  -- Null, and so refused, for anyone but a person.
  member_id text not null references members (id) generated always as (
    iif(on_behalf_of glob 'human:*', substr(on_behalf_of, 7), null)
  ) virtual,
  requested_at text not null,
  expires_at text not null,
  decided_by text,
  decided_at text,
  sole_human_self_approval integer not null check (sole_human_self_approval in (0, 1)),
  -- The call that used it.
  used_by text,
  used_call_hash text,
  check ((state = 'used') = (used_by is not null)),
  check (used_call_hash is null or used_by is not null)
) strict;

create trigger approvals_update before update on approvals
when old.state in ('denied', 'expired', 'used') begin
  select raise(abort, 'the approval is over');
end;

-- Each call once, on the UTC day it was first asked.
create table counted_calls (
  member_id text not null references members (id),
  call_id text not null,
  call_hash text not null,
  day text not null check (day glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  primary key (member_id, call_id, call_hash)
) strict;

create index counted_calls_day on counted_calls (member_id, day);

-- The client events that were recorded. An event may be pruned from the log, so nothing refers to it.
create table reported (
  session_id text not null references sessions (id),
  client_event_id text not null,
  event_id text not null,
  primary key (session_id, client_event_id)
) strict;
`;

/** The newest decision of each call, so that nobody has to search the log for it. */
const FOURTH = `
create table newest_calls (
  member_id text not null references members (id),
  call_id text not null,
  seq integer not null,
  primary key (member_id, call_id)
) strict;

insert into newest_calls (member_id, call_id, seq)
select member_id, body ->> '$.data.callId', max(seq) from events
where body ->> '$.kind' = 'tool.decided' group by 1, 2;

create trigger events_decided after insert on events
when new.body ->> '$.kind' = 'tool.decided' begin
  insert into newest_calls (member_id, call_id, seq)
  values (new.member_id, new.body ->> '$.data.callId', new.seq)
  on conflict (member_id, call_id) do update set seq = excluded.seq;
end;
`;

/** Who wrote an item, and when. */
const AUTHORSHIP = `
  created_by text not null,
  on_behalf_of text not null,
  -- Null, and so refused, for anyone but a person.
  member_id text not null references members (id) generated always as (
    iif(on_behalf_of glob 'human:*', substr(on_behalf_of, 7), null)
  ) virtual,
  created_at text not null`;

/** `seq` is the order they were added in. */
const FIFTH = `
create table goal (
  only_row integer primary key check (only_row = 1),${AUTHORSHIP},
  text text not null
) strict;

create table decisions (
  seq integer primary key,
  id text not null unique,${AUTHORSHIP},
  title text not null,
  text text not null,
  supersedes text references decisions (id)
) strict;

create trigger decisions_update before update on decisions begin
  select raise(abort, 'decisions never change');
end;

create table tasks (
  seq integer primary key,
  id text not null unique,${AUTHORSHIP},
  title text not null,
  text text not null,
  state text not null check (state in ('open', 'in-progress', 'done', 'dropped')),
  assignee_id text references members (id),
  globs text not null check (json_valid(globs)),
  branch text,
  updated_at text not null
) strict;

create table handoffs (
  seq integer primary key,
  id text not null unique,${AUTHORSHIP},
  to_member_id text not null references members (id),
  to_client text check (to_client in ('claude-code', 'codex')),
  channel text not null check (channel in ('shared', 'private')),
  state text not null check (state in ('open', 'accepted')),
  drafted_by text not null check (drafted_by in ('member', 'agent')),
  done text not null,
  remaining text not null,
  open_questions text not null,
  task_id text references tasks (id),
  branch text,
  commit_hash text,
  worktree text,
  -- What was handed over. A lease ends long before the handoff, so nothing refers to it.
  lease_ids text not null check (json_valid(lease_ids)),
  accepted_at text,
  check ((state = 'accepted') = (accepted_at is not null))
) strict;

create trigger handoffs_update before update of
  seq, id, created_by, on_behalf_of, created_at, to_member_id, to_client, channel, drafted_by, done,
  remaining, open_questions, task_id, branch, commit_hash, worktree, lease_ids
on handoffs begin
  select raise(abort, 'a handoff keeps what it says');
end;

create trigger handoffs_accept before update of state, accepted_at on handoffs
when old.state <> 'open' or new.state <> 'accepted' begin
  select raise(abort, 'a handoff is accepted once');
end;

create table nudges (
  seq integer primary key,
  id text not null unique,${AUTHORSHIP},
  to_member_id text not null references members (id),
  channel text not null check (channel in ('shared', 'private')),
  text text not null,
  read_at text
) strict;

create trigger nudges_update before update of
  seq, id, created_by, on_behalf_of, created_at, to_member_id, channel, text
on nudges begin
  select raise(abort, 'a nudge keeps what it says');
end;

create trigger nudges_read before update of read_at on nudges
when old.read_at is not null or new.read_at is null begin
  select raise(abort, 'a nudge is read once');
end;
`;

/** For the deltas of the brief. Nothing else reads it, so it has the lease as one value. */
const SIXTH = `
create table ended_leases (
  lease text not null check (json_valid(lease)),
  id text not null unique generated always as (lease ->> '$.id') virtual,
  ended_at text not null
) strict;
`;

/**
 * Deleting old events up to a signed checkpoint. Decisions and handoffs are made anew without the
 * references to an item that may be gone by now, because SQLite can't drop a reference.
 */
const SEVENTH = `
create table checkpoints (
  seq integer primary key, -- that of the last event deleted
  id text not null unique,
  cut_event_id text not null,
  cut_hash text not null,
  events_deleted integer not null,
  retention text not null check (json_valid(retention)),
  ts text not null,
  signature text not null
) strict;

-- INSERT OR REPLACE would remove a checkpoint with the same id without running checkpoints_delete.
create trigger checkpoints_insert before insert on checkpoints begin
  select raise(abort, 'checkpoint exists')
    where exists (select 1 from checkpoints where id = new.id);
  select raise(abort, 'a checkpoint names an event that is there')
    where not exists (
      select 1 from events
      where seq = new.seq and event_id = new.cut_event_id and hash = new.cut_hash
    );
  -- The numbers of events have no gaps.
  select raise(abort, 'a checkpoint counts the events since the last one')
    where new.events_deleted <> new.seq - ifnull((select max(seq) from checkpoints), 0);
end;

create trigger checkpoints_update before update on checkpoints begin
  select raise(abort, 'checkpoints never change');
end;

create trigger checkpoints_delete before delete on checkpoints begin
  select raise(abort, 'checkpoints are never deleted');
end;

drop trigger events_delete;
create trigger events_delete before delete on events
when old.seq > ifnull((select max(seq) from checkpoints), 0) begin
  select raise(abort, 'events go only up to a checkpoint');
end;

create table new_decisions (
  seq integer primary key,
  id text not null unique,${AUTHORSHIP},
  title text not null,
  text text not null,
  supersedes text
) strict;
insert into new_decisions
  (seq, id, created_by, on_behalf_of, created_at, title, text, supersedes)
select seq, id, created_by, on_behalf_of, created_at, title, text, supersedes from decisions;
drop table decisions;
alter table new_decisions rename to decisions;

create trigger decisions_update before update on decisions begin
  select raise(abort, 'decisions never change');
end;

create table new_handoffs (
  seq integer primary key,
  id text not null unique,${AUTHORSHIP},
  to_member_id text not null references members (id),
  to_client text check (to_client in ('claude-code', 'codex')),
  channel text not null check (channel in ('shared', 'private')),
  state text not null check (state in ('open', 'accepted')),
  drafted_by text not null check (drafted_by in ('member', 'agent')),
  done text not null,
  remaining text not null,
  open_questions text not null,
  task_id text,
  branch text,
  commit_hash text,
  worktree text,
  -- What was handed over. A lease ends long before the handoff, so nothing refers to it.
  lease_ids text not null check (json_valid(lease_ids)),
  accepted_at text,
  check ((state = 'accepted') = (accepted_at is not null))
) strict;
insert into new_handoffs
  (seq, id, created_by, on_behalf_of, created_at, to_member_id, to_client, channel, state, drafted_by,
   done, remaining, open_questions, task_id, branch, commit_hash, worktree, lease_ids, accepted_at)
select seq, id, created_by, on_behalf_of, created_at, to_member_id, to_client, channel, state, drafted_by,
  done, remaining, open_questions, task_id, branch, commit_hash, worktree, lease_ids, accepted_at
from handoffs;
drop table handoffs;
alter table new_handoffs rename to handoffs;

create trigger handoffs_update before update of
  seq, id, created_by, on_behalf_of, created_at, to_member_id, to_client, channel, drafted_by, done,
  remaining, open_questions, task_id, branch, commit_hash, worktree, lease_ids
on handoffs begin
  select raise(abort, 'a handoff keeps what it says');
end;

create trigger handoffs_accept before update of state, accepted_at on handoffs
when old.state <> 'open' or new.state <> 'accepted' begin
  select raise(abort, 'a handoff is accepted only once');
end;
`;

/** Each runs in a transaction of its own, which also sets `user_version` to its number. */
export const MIGRATIONS: readonly { number: number; sql: string }[] = [
  { number: 1, sql: FIRST },
  { number: 2, sql: SECOND },
  { number: 3, sql: THIRD },
  { number: 4, sql: FOURTH },
  { number: 5, sql: FIFTH },
  { number: 6, sql: SIXTH },
  { number: 7, sql: SEVENTH },
];
