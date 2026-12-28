# D-124: The dashboard: sign-in, sessions and pages

- **Status:** Decided, 2026-12-28, by the Room lead (KC-130).

## Context

The server serves a small web dashboard (brief §7). Its sign-in is a one-time link from `koala dashboard`, links are short-lived, and the
pages have CSRF protection and a strict CSP (brief §10). It has to be readable without JavaScript and usable with a keyboard.

## Decision

1. **There is no JavaScript at all.** The server writes HTML, and every action is a form. So the CSP allows no script, and there is no build step.
2. **`POST /v1/dashboard/links` makes a link**, for every role, people only. The answer has a `code` and when it ends, 5 minutes later. The link is
   `<server-url>/dashboard/sign-in?code=<code>`. The code is a secret with the prefix `dash_`, and the server keeps only its hash.
3. **Opening the link doesn't use it up.** `GET /dashboard/sign-in` shows a button, and only its `POST` signs in. A chat or a virus scanner that looks at a link
   would otherwise spend it. The code works once. Every code that doesn't work gets the same page.
4. **A session belongs to the room token that made its link.** Each request checks that token again, so revoking it, or forgetting the member, ends the session at once.
   A session ends after 12 hours, or with "Sign out". The role is read anew for each request.
5. **Links and sessions are only in memory.** A restart of the server ends them. There are at most 5 open links and 5 sessions for each token; a new one ends the oldest. Signing in
   also ends the session that the browser had.
6. **The cookie** is `koala_dashboard`, with `HttpOnly`, `SameSite=Strict`, `Path=/dashboard` and, over HTTPS, `Secure`. It holds a random secret, of which the server
   keeps the hash.
7. **Every `POST` needs an `Origin` header of this server and, once signed in, the session's form token.** Anything else is refused before a change. The form
   token is made from the cookie's secret with HMAC, so it isn't the cookie's value and nothing is stored. Signing in needs only the `Origin` header, because there is no session yet.
8. **Every page asks the API's own handlers**, as the member, with the client `dashboard`, through the same checks: role, input, visibility and request count.
   Pages never read the store. So a page can't show what the API would not.
9. **Every dashboard answer has these headers**: `Content-Security-Policy: default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
   `Referrer-Policy: same-origin`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` and `Cross-Origin-Opener-Policy: same-origin`.
   With `no-referrer`, browsers send `Origin: null` with a form, and point 7 would refuse every one.
10. **All text from the room is escaped**, in one place: a template function that escapes every value that isn't HTML it made itself.
    It leaves invisible characters out of names. In a path it writes them out, such as `\u{200b}`, because someone who approves a change has to see that a path isn't the one
    it looks like.
11. **Pages have** a language, a title, one `h1`, a skip link, labelled navigation with `aria-current`, table headers with a scope, and visible focus. A state is always a word, never
    only a colour. Buttons with the same word have an accessible name that says what they act on.
12. **After a form, the server redirects** (303) to the page, so reloading doesn't send it again. A refusal shows the error's `message` and `next` on a page with
    the error's HTTP status. A form that is too large gets 413, where the API says 400.
13. **In parts.** KC-130: sign-in, who holds what, and approvals. KC-137: tasks, handoffs and activity ([D-125](D-125-dashboard-pages.md)). KC-139: the owner's settings.

## Pages of KC-130

| Request                                               | Signed out                       | Signed in                                                                                                                                                                                                     |
| ----------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /dashboard/sign-in?code=`                        | a page with the button           | the same                                                                                                                                                                                                      |
| `POST /dashboard/sign-in` (`code`)                    | cookie, then 303 to `/dashboard` | the same, with a new session                                                                                                                                                                                  |
| `POST /dashboard/sign-out` (`form`)                   | 303 to `/dashboard`              | ends the session, clears the cookie                                                                                                                                                                           |
| `GET /dashboard`                                      | 401, how to get a link           | who holds what: the leases of `GET /v1/status`, with holder, paths, state and end                                                                                                                             |
| `GET /dashboard/approvals`                            | 401                              | the pending approvals of `GET /v1/approvals`, with two buttons for each when the approval policy lets this member decide it. With more than one page of them, it shows the first and says that there are more |
| `POST /dashboard/approvals/{id}` (`form`, `decision`) | 401                              | decides, then 303 to `/dashboard/approvals`                                                                                                                                                                   |
| `GET /dashboard/style.css`                            | the style sheet                  | the same                                                                                                                                                                                                      |

Form bodies are `application/x-www-form-urlencoded`, at most 4 KB, with exactly these fields, each once. Other paths under `/dashboard` are a 404 page, and
another method, also `HEAD`, is a 405 page with `Allow`. The server's log names no endpoint for a page, and never its query.

## Known limits

- Browsers don't keep cookies apart by port. Another program that serves pages on the same host name gets the cookie when a page under its `/dashboard` is opened. It
  would have to run on the member's own computer or the room's host.
- The code of a used or expired link stays in the browser's history.
- Without HTTPS, only the server's own computer can open the dashboard, as for the API (D-118).

## Considered

- The code after `#`: it never reaches the server's logs, but reading it needs JavaScript.
- Sessions in the store: they would survive a restart, but need a migration and a place in retention.
- The room token as the cookie: it lasts forever and would sit in the browser.
