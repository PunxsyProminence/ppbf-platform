# ADMINRECS-2 plan: consent and escalation admin pages (36-F15, F14, F13)

Lane brief: `docs/lane-briefs/WAVE5_2026-12-14.md`, section ADMINRECS-2, on branch `overwatch/lane-briefs`. The rulings quoted are App Overwatch's technical rulings, not Jason's.

All three findings were confirmed again at origin/main `8b62a91c3990bb528232b770014d2e4a522ec084`. None are dropped. Paths are under `apps/web/`. Labels: OBSERVED (read in code, file:line), INFERRED, UNVERIFIED.

One PR. No code is written before "OVERWATCH: GO".

## As built (after "OVERWATCH: GO", 2026-12-14)

The answers: QUESTION 1 **A** (ask the gate per row), QUESTION 2 **A** (a 5xx is not known). The GO's four conditions on the escalations page and its condition on the consent route are built and tested, as follows:
1. `load` returns filled, failed or overtaken. Only the newest read failing patches the row or sets the stale line.
2. When no list is on screen (a tab loading), a failed kept re-read says the list could not be loaded.
3. A lost reply whose record shows the escalation open says "The record does not show it resolved yet. Your reason is still here."
4. The stale line and "Unavailable" clear when a read fills the list or the tab changes.
- On the route: the test that nothing of a former guardian leaves the server is kept. A current guardian's photos-only case pins the row's exact keys.

Changed in review (two fresh-context reviewers):
- **The dialog says the newest read.** The record read comes before the tab re-read, so the re-read can be newer. `rereadShownTab` now returns the newest word on the escalation. A row in the re-read wins over an older record read. A row that left a tab the record put it on reads "no longer shows this escalation", so it is not known. A record read showing it resolved stands.
- **"Not resolved yet" for every lost reply, not only a timeout.** After a 5xx or a dropped connection the server may still finish the close, so "The record shows it is not resolved" read close to "not saved". The ADMINRECS-1 test for a lost reply with an open record now expects the "yet" wording.

Size: 278 changed lines outside tests (`route.ts` 63, consent `page.tsx` 9, escalations `page.tsx` 206). The plan below is kept as written.

## 36-F15 (first): a current guardian's photos-only choice still reads "Consent on file"

**What is wrong (OBSERVED).**
- `src/server/pilot/guardianConsent.ts:636-644`: `consent.ok` counts a guardian as consented when their status is `signed`, whatever `covers_video` says. So a minor whose current guardian signed photos only has `ok: true`.
- `app/api/pilot/admin/athlete-consent/route.ts:302-316`: the photos-only flag (`retained_photo_only`) is set only from `consent.retained`, a former guardian's kept choice.
- `src/server/pilot/videoPlaybackConsent.ts:290-301`: the video gate refuses a current guardian's signed photos-only choice (`GUARDIAN_CONSENT_EXCLUDES_VIDEO`).
- `app/admin/athlete-consent/page.tsx:608-611`: the badge reads plain "Consent on file" unless the flag is set.
- Result: the row reads "Consent on file" while video of the child is blocked.

**Ruling.** The row says "Consent on file: photos only, not video" whenever the video gate would refuse because of a signed photos-only choice, from a current guardian or a former one. Use the gate's own rule, not a second copy. Only the flag goes out. What the gates allow does not change.

**Fix (recommended, option A below).**
- In the route's GET, for each minor row whose `consent.ok` is true (only those rows read "Consent on file"), ask the gate itself: call `assertConsentCoversVideo(organizationId, athleteId)` and read the refusal with `coverageRefusalKind`. The flag is set when the kind is `excludes_video`.
  - This is the pattern `withdrawnConsentAthleteIds` already uses (`videoPlaybackConsent.ts:401-420`): the gate's own check, read-only, no lock, no audit row, in batches of 8.
  - For a minor whose `consent.ok` is true, the gate cannot refuse as `withdrawn` or `unreadable` (INFERRED from `guardianConsent.ts:637-644` and `:533-535`: a linked guardian whose status is not `signed` is missing, and a kept former choice that is not `signed` makes `ok` false). So `excludes_video` there is exactly "a signed photos-only choice, current or former".
  - A thrown error that is not a refusal (`coverageRefusalKind` returns null) is a fault. It is thrown, and the GET answers with its error, as a failure of the main read does today. It is never read as "covers video".
  - Adult rows are not asked: an adult's row already has its own photos-only wording (`own_state: 'photos_only'`), and the flag is never on an adult's row.
- The flag is renamed `photo_only` (it is no longer only a former guardian's). The only reader is `app/admin/athlete-consent/page.tsx` (OBSERVED: `grep -rn retained_photo_only` finds the route, the page and their two tests, nothing else). The page reads `photo_only`; the wording is unchanged.
- The inline copy of the rule at `route.ts:309-312` (the `normalizeWaiverStatusText(...) === 'signed' && coversVideo === false` test over `retained`) is removed.

**What the added read makes the server do.** For each minor with consent on file, one more run of the gate's reads: the guardian consent read (`checkGuardianMediaConsent`: links, current rows, kept former choices) and the date-of-birth read in `readAdultOwnMediaConsent` (null for a minor, `guardianConsent.ts:339`). The list read already does the guardian consent read once per athlete, so this about doubles it for those rows. It runs in batches of 8, after the list read.

**What it takes off the screen.** Nothing while it runs: the page waits for the one GET, as today. If a gate read fails, the GET fails, and the page shows its existing "could not load" state, as it does when the list read fails today. A row never reads "Consent on file" for a gate answer that was not read.

**Known gap (INFERRED).** The list read and the gate read are two reads. If a guardian changes their choice between them, the flag follows the second read. A reload shows both agreeing. No lock is taken, as in `withdrawnConsentAthleteIds`.

**Tests (fail on origin/main first).**
- `route.test.ts`: a minor whose current guardian signed photos only (`perGuardian` signed, `coversVideo: false`, `ok: true`): `photo_only: true`, nothing else about the guardian added. Fails on main (no flag).
- `route.test.ts`: the existing former-guardian cases kept, re-pointed at `photo_only`; a row covering video carries no flag; a row not ok carries no flag; an adult's row carries no flag and the gate is not asked; a fault from the gate fails the GET (not a row without the flag).
- `page.test.tsx`: a row with `photo_only: true` reads "Consent on file: photos only, not video" under the "Consent on file" filter. Fails on main (main reads `retained_photo_only`).

## 36-F14: the page says "resolved" while the row still shows open

**What is wrong (OBSERVED).** `app/admin/escalations/page.tsx:296-305` (answered refusal) and `:315-333` (lost reply): `readEscalationStatus` reads the record and finds it resolved, then `load(shownFilter.current, true)` re-reads the tab. If that re-read fails, `keepOnFailure` keeps the old list (`:198`), so the message says "The record shows this escalation resolved." while the row on screen still says open, and the tiles still count it.

**Ruling.** Set that row from the record just read. A row that no longer fits the tab on screen leaves the list, and the counts follow.

**Fix.**
- `readEscalationStatus` returns the escalation it found, not only its status.
- `load` returns whether it filled the list.
- After a record read that found the escalation, if the re-read of the tab fails, the row in `items` is replaced by the record just read. If its status no longer fits the tab on screen (for example resolved, on Open), it leaves the list. The tiles count from `items`, so they follow.
- "Every lane, added": when a failed read keeps an old list on screen, every count and "nothing" line that uses it must say the read failed. On this page those are:
  1. the four count tiles (Critical, High, Pain report, Total; `page.tsx:452-467`);
  2. the empty line "No {tab} escalations right now." (`:510`).
  A new `listStale` state is set when a kept-list re-read fails and cleared by any read that fills the list. While it is set, the tiles read "Unavailable" (the word they already use for a failed read) and a line above the list says the list could not be read again and shows what was read before. The empty line is not shown while it is set. The kept list itself stays on screen, as ADMINRECS-1 ruled.
  - This also covers the existing case where the record could not be read and the re-read failed (`page.render.test.tsx:711`): today the tiles there count the old list without saying so.
- No other count on this page uses `items` (OBSERVED: `grep -n "items\|counts"` in the render).

**What the reads make the server do.** No new read: the same record read and tab re-read as today.

**Tests (fail on origin/main first).**
- Lost reply; the record shows it resolved; the tab re-read fails: on Open, the row leaves the list, the tiles read "Unavailable", and the stale line shows. Fails on main (the row stays with "Open" and the tiles count it).
- Same on the All tab: the row stays and shows resolved, with its reason.
- Answered refusal because it is already resolved, and the re-read fails: same as the first case.

## 36-F13: a stalled network keeps the Resolve box open until a reload

**What is wrong (OBSERVED).** `page.tsx:274-283`: the Resolve POST and its body read have no time limit. If the network stalls without failing, `resolveBusy` stays true (`:340-341`), and Cancel and Escape are disabled by design (`:124-136`, `:706-713` of the dialog), so only a reload closes the box. The record read (`readEscalationStatus`, `:342-354`) and the tab re-read (`load`, `:186-206`) that follow have no limit either.

**Ruling.** Stop waiting after 15 seconds and treat it as a lost reply, as the code already does for no answer. The reads that follow get the same limit. The typed reason stays.

**Fix.**
- A small helper in the page: one `AbortController` per request, aborted after 15 000 ms. The timer covers the fetch and its body read, and is cleared when they finish.
- The Resolve POST uses it. A timeout lands in the existing lost-reply branch: "Not known whether it was resolved. Reading it again…", then the record is read and what it shows is said. The reason stays in the box.
- `readEscalationStatus` and the re-reads after a close (`load(..., true)` and the success path's `load`) use the same limit. A timed-out read is a failed read: "could not be read" for the record, and a kept list with the stale line (F14) for the tab.
- Tab loads from switching tabs, Acknowledge and Scan are not changed (the ruling names the Resolve box and the reads that follow it).
- Worst case the box stays busy for 45 seconds (POST, record read, tab re-read, 15 s each), then can be closed. INFERRED; stated for Overwatch.

**Related, in the same function (QUESTION 2 below).** `page.tsx:296`: any answer that is not ok is treated as an answered refusal, a 5xx included, so a server error reads "Not resolved: <error>". "Every lane, added" says that after a 5xx the result is not known and only a 4xx is a refusal. Recommended: a 5xx goes to the lost-reply branch.

**Tests (fail on origin/main first; fake timers).**
- A Resolve POST that never answers: after 15 s, "Not known whether it was resolved. Reading it again…", the record is read, and what it shows is said; the reason is still in the box; Cancel then closes it. Fails on main (the box stays "Resolving…").
- A POST that times out and a record read that never answers: after another 15 s, "Still not known whether it was resolved: the record could not be read. Your reason is still here."
- Before 15 s nothing is said and the box stays busy (the limit is not shorter).
- If QUESTION 2 is A: a 500 on the POST reads "Not known…", not "Not resolved: …". Fails on main.

## Allowlist (paths under `apps/web/`)

- `app/api/pilot/admin/athlete-consent/route.ts`, `app/api/pilot/admin/athlete-consent/route.test.ts`
- `app/admin/athlete-consent/page.tsx`, `app/admin/athlete-consent/page.test.tsx`
- `app/admin/escalations/page.tsx`, `app/admin/escalations/page.render.test.tsx`
- `docs/current/ADMINRECS2_PLAN.md` (this file, updated to what was built)

Not touched: `src/server/pilot/videoPlaybackConsent.ts` and `guardianConsent.ts` (unless QUESTION 1 is B), any `requireRole`, `RoleSessionGate`, `allowedRoles`, audit write or migration.

**Collisions.** No open PR touches these files (checked with `gh api` over the 13 open PRs at the time of this plan). No other wave-5 section names them.

**Size (estimate).** About 120 changed lines outside tests: route about 30, consent page about 5, escalations page about 85. Tests about 250.

**Pass/fail test.** `cd apps/web && npx jest app/api/pilot/admin/athlete-consent/route.test.ts app/admin/athlete-consent/page.test.tsx app/admin/escalations/page.render.test.tsx`, with the negative control: the new cases fail with origin/main's three source files swapped in.

**Reviewers.** Two fresh-context subagents: one on the fix against the findings and edge cases; one on whether any role, gate, reader, consent rule or audit row changed meaning, across roles and organizations.

No migration, no new outgoing message, no AI, no new warning beyond the ruled wording.

## Questions

**QUESTION FOR App Overwatch: 36-F15, ask the gate per row, or share the gate's rule as a pure function?**
- **A. Ask the gate per row in the route (recommended).** `assertConsentCoversVideo` plus `coverageRefusalKind`, as `withdrawnConsentAthleteIds` does. Inside this lane's allowlist; the gate file is not touched. Cost: about twice the consent reads for minors on file, and two reads that can disagree for a moment.
- **B. Move the guardian part of the gate into an exported pure function in `videoPlaybackConsent.ts`** that takes the consent answer and returns the refusal, used by the gate and by the route. No extra read and one answer for both, but it edits the playback gate, outside this lane's file list.
- Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (photo-only rulings OD-2026-10-05-016, -021, -022 and OD-2026-10-06-006 are about what the gates do, not this route), the WAVE5 ADMINRECS-2 section, `docs/current/CLOUD_LANE_RULES.md`.

**QUESTION FOR App Overwatch: a 5xx on Resolve, a refusal or not known?**
- **A. Not known (recommended).** A 5xx goes to the lost-reply branch: "Not known whether it was resolved. Reading it again…", as "Every lane, added" says for a 5xx. A 4xx stays an answered refusal.
- **B. Leave it.** Out of this lane's three findings; a later lane takes it.
- Checked, not answered in: the WAVE5 ADMINRECS-2 section (names only the 15 s limit), "Every lane, added" (states the rule but does not say whether this lane applies it here), `docs/current/OWNER_DECISIONS.md`.
