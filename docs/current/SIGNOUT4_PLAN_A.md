STATUS: WAITING-FOR-OVERWATCH

```text
SESSION: SIGNOUT-4 (claude/happy-rubin-h3q496)
MIGRATIONS: NONE
STACKED ON: NONE
CONTESTED: apps/web/src/lib/signOut.ts is held by SIGNOUT-3 #2603 (open); this PR does not touch it (see Q2). No other open PR touches ProfileSettings.tsx, its test, or the logout-all route (file lists of all 21 open PRs read with gh api, 2026-12-11).
SCOPE: Lane SIGNOUT-4 (fix, plan first), App Overwatch 2026-12-11, from REVIEW-3P round 24 finding 24F-F6: "Sign out of every device" never reports done while other devices stay signed in.
```

# SIGNOUT-4 PR a plan: "Sign out of every device" never says done when other devices stay signed in (24F-F6)

Lane SIGNOUT-4, PR a of 1. Read-only plan. Nothing is built until a comment starting "OVERWATCH: GO".
Base: origin/main `a69b544c710bd07b56735fee66a97690422c3b3d` (the finding was confirmed by the review lane at `fb5bbcdd`; every line below is re-read at `a69b544`).
Read first: `AGENT_KERNEL.md`, `docs/current/CLOUD_LANE_RULES.md` (origin/main). `ACK PROCEDURE 2026-11-24`.

## The finding, re-checked at origin/main `a69b544`

**24F-F6 (REVIEW-3P, confirmed by the review lane at fb5bbcdd): CONFIRMED at a69b544 (OBSERVED, code read; not yet run).**
Quote: "'Sign out of every device': if this device's session had already ended, it reports done and other devices stay signed in."

The path, step by step:

1. `apps/web/app/api/pilot/auth/logout-all/route.ts:68` calls `requirePrincipalForSignOut(request)` before anything else. The revoke is `route.ts:73`, `revokeOwnSessionsInOrganization(principal.accountId, principal.organizationId)`.
2. `requirePrincipalForSignOut` (`apps/web/src/server/pilot/http.ts:58-60`) is `requirePrincipalAllowingPinChange` (`http.ts:36-42`), which throws `Error('Unauthorized')` when `resolvePrincipal` returns null. The route test states when that is: "no cookie, an unknown token, a revoked or expired one, and a deleted account alike" (`route.test.ts:80-81`).
3. `jsonError` turns that into a 401 (`http.ts:230-231`). So a 401 from logout-all means the route never knew whose account it was and revoked nothing (`route.test.ts:86-88` asserts no revocation call and no audit row on the 401).
4. `apps/web/components/ProfileSettings.tsx:219-225` treats that 401 as done: no message, `leaveSignedOut()` clears the role cache and loads `/login`, exactly as after a real success (`ProfileSettings.tsx:246`).
5. The test pins that behaviour: `components/ProfileSettings.signOut.test.tsx:155-162`, "a 401 (no session left on this cookie, e.g. after an unconfirmed try) leaves for /login".

So: a person whose session on this device had expired (24 h) or been ended, who presses "Sign out of every device" to throw out a phone they lost, lands on the sign-in page as if it worked, while the lost phone's session is untouched.

The review's side note, re-checked: `apps/web/src/lib/signOut.ts:39-41` says logout-all "keeps its own [words]: its 401 rule differs (Overwatch, #2582)". At a69b544 the rule does not differ: `signOut.ts:13-14` and `:24` count a 401 from `/api/pilot/auth/logout` as done, and `ProfileSettings.tsx:222` does the same for logout-all. CONFIRMED (OBSERVED). Search of `docs/current/OWNER_DECISIONS.md` for "logout-all", "every device", "sign out everywhere", "SIGNOUT", "21G-F4" and "401" with sign/session found no ruling on what logout-all's 401 means (2026-12-11); the review says the same ("no OD found").

Why the logout route's rule is right there and wrong here: `/logout` is asked to end THIS session, and a 401 means this session is already not live, which is the state asked for. `/logout-all` is asked to end the OTHER sessions too, and a 401 means none of them was touched.

## The options (posted below as QUESTION FOR App Overwatch)

**A (recommended): on a 401, say so and send them to sign in.** The screen shows, in the existing alert slot under the button: "This device was already signed out. Sign in again, then use Sign out of every device." With it, one button, "Sign in again", which takes the existing exit (`leaveSignedOut`: clear the role cache, load `/login`, by document load when leaving a camera page). Nothing leaves automatically, so the words are read before the page changes.
- True in every 401 case. Expired or revoked here: the words are exact. The retry case the current comment names (an earlier press whose answer was lost, so the revoke may in fact have run): the device is signed out, the words do not claim the other devices are, and doing it again after signing in is harmless (it ends the new session too, and they sign in once more).
- No route change, no new credential handling, no change to session lifetime, revocation rules or cookie attributes. A real success (200 with `ok: true`) still leaves for `/login` exactly as today; a refusal, a gateway 502/503/504, an OK without a readable body and a thrown request keep today's words.
- Not chosen inside A: sending them to `/login` at once with the words shown there. That needs `SignInPanel.tsx`, which SIGNOUT-3 #2603 holds and which is outside this lane's allowlist.

**B: end the other sessions without a live session here.** Something other than a live session must prove it is the same person. The two candidates:
- B1, the dead cookie's own token (expired or revoked row still names the account). A token that was revoked, for example by an admin because it was stolen, would gain a new power over the account, and rows are hard-deleted after the retention window (`auth.ts:980-987`), so it would also work only sometimes. Not recommended.
- B2, the person proves it again in the same step (PIN, password, email link or Microsoft). That is new credential handling on the logout-all route, which the brief says needs its own QUESTION, and the result is the same as A's "sign in, then press it" with more code in the sign-in path. Not recommended.

## The fix (option A), if GO

- `apps/web/components/ProfileSettings.tsx`, the sign-out-everywhere handler (`:188-247`) and its words:
  - a new constant next to `SIGN_OUT_UNCONFIRMED` (`:42`): `'This device was already signed out. Sign in again, then use Sign out of every device.'`;
  - the 401 branch (`:219-225`) no longer calls `leaveSignedOut()`; it shows that line in the existing `role="alert"` paragraph (`:450-452`) and a "Sign in again" button (`btn btn--ghost`, the same class as the button beside it, so the tap floor holds) whose click runs `leaveSignedOut()`;
  - the comment at `:219-221` rewritten to say why a 401 is not done here;
  - the button is shown only while that 401 message is the one on screen, and pressing "Sign out of every device" again clears it first (`setSignOutEverywhereError(null)` already runs at `:206`).
- `apps/web/components/ProfileSettings.signOut.test.tsx`: the 401 test (`:155-162`) is replaced by the SIGNOUT-4 cases below; every other case stays.
- `apps/web/src/lib/signOut.ts:39-41`: not changed in this PR (held by #2603, see Q2). With A the comment becomes true as written: logout-all's 401 rule does differ.
- The logout-all route: not changed (A does not need it).

A changed action, named (AGENT_KERNEL "A changed or removed action is named"): after a 401 the screen no longer leaves for `/login` on its own; it shows the line and a new "Sign in again" button that does.

## File allowlist

- `apps/web/components/ProfileSettings.tsx` (sign-out-everywhere handler, its words, its section's markup at `:433-453` only)
- `apps/web/components/ProfileSettings.signOut.test.tsx`
- `docs/current/SIGNOUT4_PLAN_A.md` (this plan)
- If Q2 is answered B after #2603 merges: `apps/web/src/lib/signOut.ts`, comment lines only.

Not touched: the logout-all route and its test, `src/server/pilot/http.ts`, `auth.ts`, any role, gate, reader, consent rule or audit row, session lifetime, revocation, cookie attributes.

## Named test (pass/fail)

`cd apps/web && npx jest components/ProfileSettings.signOut.test.tsx -t "SIGNOUT-4"`

Cases:
1. a 401 from logout-all shows "This device was already signed out. Sign in again, then use Sign out of every device.", does not call `router.replace`, does not clear the role cache, and the alert text never says every device / everywhere is signed out;
2. pressing "Sign in again" after that clears the role cache once and replaces to `/login`;
3. a 200 with `ok: true` still clears the role cache and leaves for `/login` with no alert (the done path is unchanged);
4. after the 401 line, pressing "Sign out of every device" again and getting a 200 leaves for `/login` (the line does not block a real success).

Negative control: run the same file against origin/main's `ProfileSettings.tsx` (`git show origin/main:apps/web/components/ProfileSettings.tsx` into a throwaway copy, the new test file unchanged); cases 1, 2 and 4 must fail there. Recorded in the build PR with the output.

Also run: the whole `components/ProfileSettings*.test.tsx` set, `npm run typecheck` and `npm run lint` for apps/web.

## Size

About 20-30 changed lines in `ProfileSettings.tsx`, about 50 test lines. Well under 400.

## Reviewers (after the build)

Two fresh-context subagents, each given this brief and the diff: one checks the fix against 24F-F6 and its edge cases (expired, revoked, lost-answer retry, 401 then success, camera page exit); one checks that no role, gate, reader, consent rule or audit row changed meaning, across roles and organizations. Findings fixed or answered in the PR.

## Questions

QUESTION FOR App Overwatch: On a 401 from "Sign out of every device", which way do we go?
- A (recommended): say "This device was already signed out. Sign in again, then use Sign out of every device." with a "Sign in again" button to `/login`. No route change. About 25 lines.
- B: end the other sessions without a live session here. B1 (accept the dead cookie's token) gives a revoked token new power; B2 (re-prove the sign-in in the same step) is new credential handling and needs its own owner question first.
Plain English: if this device's sign-in had already run out, we tell the person that, ask them to sign in and press it again, instead of pretending every device was signed out.
Checked, not answered in: docs/current/OWNER_DECISIONS.md (searched "logout-all", "every device", "sign out everywhere", "SIGNOUT", "21G-F4", "401"), docs/current/CLOUD_LANE_RULES.md, this brief, this PR's comments (none yet).

QUESTION FOR App Overwatch: The stale `signOut.ts:39-41` comment ("its 401 rule differs"), which #2603 holds?
- A (recommended): leave it. With option A it becomes true as written, so no edit is needed and #2603 is not touched.
- B: once #2603 merges, merge origin/main in here and sharpen it to say what differs (logout's 401 is done; logout-all's 401 is not, because it revoked nothing). 1-2 comment lines.
Checked, not answered in: the same sources.

## Rules that stay

A sign-out still ends the session everywhere it ends today. No new warnings beyond the true message. No AI. Nothing merged by this lane; no deploy, migration or production touch. `security/session-expiry-revocation` is not merged.

## 30-minute check

This session can schedule itself (send_later is available here); it checks this PR about every 30 minutes while it waits.
