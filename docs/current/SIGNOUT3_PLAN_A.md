# SIGNOUT-3 PR a plan: a late sign-out answer never undoes a fresh sign-in

Read-only plan. No build until a comment starting "OVERWATCH: GO". Base: origin/main `fb5bbcd`.
Source of the finding: the reviewer of SIGNOUT-2 PR a (#2582), pre-existing, left for a later lane by that PR's GO.

## The finding at origin/main (OBSERVED in code unless labelled)

Confirmed: yes. Paths below are under `apps/web/`.

| Step | Where |
| --- | --- |
| `/login?logout=true` (and `?reset=true`) clears the cache and sends the sign-out without waiting before the forms work | `components/SignInPanel.tsx:199-222`: `clearRoleSession()` (`:214`), then `void endThisSessionWithOutcome().then(...)` (`:216-218`). Nothing holds the forms while it is out. |
| The sign-out request carries the cookie held when it was sent, with keepalive | `src/lib/signOut.ts:17-28` (`credentials: 'include'`, `keepalive: true`, `:19-23`). |
| Its answer always clears the session cookie | `app/api/pilot/auth/logout/route.ts:68-75`: `response.cookies.set(PILOT_SESSION_COOKIE, '', { path: '/', maxAge: 0, ... })`, unconditional. |
| A sign-in sets the same cookie name and path | `app/api/pilot/auth/login/route.ts:135-141`, `password/login/route.ts:125-131`, `microsoft/callback/route.ts:229`, `magic-link/consume/route.ts:132`, `activate/route.ts:138` (all `PILOT_SESSION_COOKIE`, `path: '/'`). |
| The panel's sign-ins go out at once | PIN `SignInPanel.tsx:430`, password `:339`, email link request `:281`, Microsoft door `:843` (`window.location.assign`, `src/client/loginPageHelpers.tsx:28`), and the "/activate" link `:734`. |

So: sign out, the sign-out is slow, sign in again on the same page; the sign-in's answer sets the new cookie, then the old sign-out answer arrives and sets the same cookie to empty with max-age 0. The server revoked only the old token (the route reads the token from the request's own cookie, `route.ts:47,53`), so the new session is still live on the server but this browser has lost it and is signed out. INFERRED (browser behaviour, RFC 6265 storage model, not re-read in this session): a Set-Cookie with the same name, domain and path replaces the stored cookie, and max-age 0 removes it, in the order answers arrive.

Second path, also confirmed: `?logout=true` stays in the address after a sign-in started on that page. The effect at `:199-222` runs on every load of that address, whoever is signed in. Sequence: ask for an email link on `/login?logout=true`, open the link in another tab (sets the shared cookie), reload the first tab: it sends a sign-out with the NEW cookie and ends the new session. The PIN and password doors leave by `router.replace` (`:392`, `:476`), which replaces that history entry; the Microsoft door leaves by `location.assign`, which keeps it in history, so Back can come back to it (UNVERIFIED whether the browser restores the page from its back-forward cache, which would not rerun the effect).

Only this page sends a sign-out and lets the person carry on before the answer: the session bar (`GlobalRoleHeader.tsx:283`), search palette (`CardCatalog.tsx:403`), change-pin (`app/change-pin/page.tsx:109`) and the tablet idle sign-out (`TabletIdleSignOut.tsx:131-139`) all wait for the answer before they leave.

## Fix

1. `src/lib/signOut.ts`: `endThisSession` records each sign-out request it sends while it is unanswered; a new export `signOutsAnswered()` settles once every sign-out this page sent has answered or failed (never rejects). Every caller of `endThisSession` and `endThisSessionWithOutcome` is covered without being edited. No change to what the request sends or how its answer is read.
2. `components/SignInPanel.tsx`, every way to sign in from the panel waits for `signOutsAnswered()` before its request goes out: PIN, password, email link request (so the link can only be used after the sign-out answered), the Microsoft door, and the "/activate" link (click waits, then the same navigation). The door's existing busy state shows during the wait; the PIN and password doors' 10-second clocks start after the wait, so the wait does not eat them. The sign-out line is cleared after the wait (so a refusal that lands during the wait is not shown under the new attempt). No new words, no new control.
3. Same file: once a sign-in starts on the page, `logout`/`reset` are dropped from the address (`history.replaceState`, same path and other params). A reload or Back after that cannot sign out the new session. Before any sign-in starts the address is kept, so reloading still retries a sign-out that was refused or unanswered ("Try again").
4. The logout route: no change. It cannot know, when it answers, which cookie the browser holds by then, and the cookie clear must stay (a sign-out still ends the session and clears the cookie where it does today). Session lifetime, revocation and cookie attributes are unchanged.

A sign-out still ends exactly the session it was sent for, as today (the server reads the token from the request). The sign-in now always reaches the browser after the sign-out's answer, so the newer cookie wins.

Not changed: no role, gate, reader, consent rule or audit row (`logout` audit row, `route.ts:58-66`, untouched). No AI. `logout-all` (profile settings, waits for its answer before leaving) is not touched.

## Allowlist, test, size

- Files: `apps/web/src/lib/signOut.ts`, `apps/web/components/SignInPanel.tsx` (the logout handling and the sign-in entry points only), tests `apps/web/components/SignInPanel.test.tsx` (existing) and `apps/web/src/lib/signOut.test.ts` (new). This plan file. The logout route and its test are read, not edited (unless a reviewer finding needs it).
- Named test: `cd apps/web && npx jest components/SignInPanel.test.tsx src/lib/signOut.test.ts -t "SIGNOUT-3"`. Cases: on `/login?logout=true` with the sign-out held unanswered, the PIN, password, email link and Microsoft doors and the activate link send nothing until it answers, then go; an answer of 200, 401, 500 or a thrown request all release them; a refusal that lands during the wait is not shown under the attempt; after a sign-in starts the address has no `logout`/`reset`; before any sign-in the address keeps it; `signOutsAnswered()` settles only after every sent sign-out answered and never rejects; with no sign-out sent it settles at once (the plain `/login` and `/public` popover behave as today).
- Negative control: the same cases against origin/main's `SignInPanel.tsx` and `signOut.ts`, recorded in the PR before READY.
- Size: about 60-80 changed lines outside tests (under 400), 2 source files.
- Collisions: file lists of every open PR checked by REST at plan time (#2596-#2601, #2553-#2557, #2479, #2408, #2364): none touches `SignInPanel.tsx`, `signOut.ts`, the logout route or `app/login/`.

## QUESTION FOR App Overwatch: three choices, recommended first

Checked, not answered in: OWNER_DECISIONS.md (grep sign-out, signout, logout, sign out: only push-at-sign-out, Microsoft-link reset and tablet idle time rulings, none on ordering), CLOUD_LANE_RULES.md, this brief, #2582 body and comments (race deferred to this lane, nothing ruled on how).

- Q1, how long a sign-in waits for an unanswered sign-out.
  A (recommended): until it answers or the browser gives up on it; no new clock. Pros: "always leaves the person signed in" holds. Cons: on a hung network the door stays busy until the browser gives up.
  B: stop waiting after 10 seconds (abort the sign-out, say "Could not confirm the sign-out"). Pros: bounded. Cons: relies on a browser never applying a cookie from an aborted answer (UNVERIFIED), so the race could remain.
- Q2, other tabs.
  A (recommended): this page only (the panel, and any page reached from it without a full load). Pros: covers the reported sequence; small. Cons: a slow sign-out in tab 1 can still clear a sign-in made in tab 2.
  B: every tab, through the browser's Web Locks API. Pros: covers tab 2. Cons: more lines; support on the gym's tablets not checked (UNVERIFIED).
- Q3, the "/activate" link on the panel.
  A (recommended): the link's click waits inside `SignInPanel.tsx` (within the allowlist). Cons: covers only arriving from the panel.
  B: add `app/activate/page.tsx` to the allowlist and have its submit wait too (a few lines). Pros: covers any way in. Cons: outside the brief's allowlist.
