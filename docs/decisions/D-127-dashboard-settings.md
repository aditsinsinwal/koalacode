# D-127: The dashboard's settings

- **Status:** accepted by the Room lead, for review by the Clients lead
- **Task:** KC-139
- **Builds on:** [D-124](D-124-dashboard.md) and [D-125](D-125-dashboard-pages.md), whose points hold for this page too

## Context

The brief (§9) wants the owner to be able to change how long data is kept from the dashboard, and the dashboard to show the current values. The API has had both since
D-117, but no command or page used them.

## Decision

1. **One page, `/dashboard/settings`, last in the navigation.** Every member sees how long data is kept, which `GET /v1/status` tells them anyway.
   Only the owner sees the other settings and the form, because `GET /v1/settings` is only for the owner.
2. **The form changes only how long data is kept.** The other settings are shown in words, and the page says that it can't change them yet.
3. **For each kind of data there are two choices:** a number of days, or "Until I delete it". The form starts with what is set now. This is a change of a choice the
   owner has already made, so it isn't the preselected answer that the brief forbids for `koala init`. The number doesn't count when the other choice is taken.
4. **Keeping something for less time asks first.** The page shows what is set now and what would be, and nothing changes until the second button is pressed.
   What gets deleted can't come back, and a missing digit is easily typed. Keeping data for as long or longer is saved at once.
5. **The API checks the values.** What isn't a number goes to it as it was sent, and its words say what is wrong. Such a form is refused, never asked about.
6. **The page says that this version doesn't delete old data yet.** KC-120 removes that sentence when it deletes.

## Request

`POST /dashboard/settings` has the fields `form`, `events`, `events-days`, `content`, `content-days` and `confirmed`, each once. `events` and `content` are `days` or
`until-deleted`. Unless `confirmed` is `yes`, a shorter time gives the page that asks. A change that is saved redirects to the page (303).

## Known limits

- When two browsers change it at the same time, the last one counts, as in the API.
- A refused form has to be filled in again: the page of a refusal doesn't keep it.

## Considered

- **A list of the usual numbers of days plus a field for another one.** Rejected: without JavaScript both can be filled in, and the page would have to guess which one counts.
- **A form for every setting.** Not now: protected files and approvals decide what agents may do, and need more care than one text field.
